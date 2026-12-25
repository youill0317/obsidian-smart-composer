import { App } from 'obsidian'
import { renderToStaticMarkup } from 'react-dom/server'

import { ChatView } from '../../ChatView'
import { useApp } from '../../contexts/app-context'
import { useChatView } from '../../contexts/chat-view-context'
import { usePlugin } from '../../contexts/plugin-context'
import { useRAG } from '../../contexts/rag-context'
import { useSettings } from '../../contexts/settings-context'
import { RAGEngine } from '../../core/rag/ragEngine'
import { EmbeddingSearchResult } from '../../database/modules/vector/VectorStore'
import SmartComposerPlugin from '../../main'
import { smartComposerSettingsSchema } from '../../settings/schema/setting.types'

import {
  DISCOVERY_PANEL_STORAGE_KEY,
  buildSearchScope,
  buildWikiLink,
  formatSimilarityPercent,
  getNoteTitle,
  getRelativeFolder,
  loadDiscoveryPanelState,
  saveDiscoveryPanelState,
  truncateSnippet,
} from './discoveryPanelUtils'
import { DiscoveryResultItem, RelatedNotesPanel } from './RelatedNotesPanel'

jest.mock('../../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

jest.mock('../../contexts/chat-view-context', () => ({
  useChatView: jest.fn(),
}))

jest.mock('../../contexts/plugin-context', () => ({
  usePlugin: jest.fn(),
}))

jest.mock('../../contexts/rag-context', () => ({
  useRAG: jest.fn(),
}))

jest.mock('../../contexts/settings-context', () => ({
  useSettings: jest.fn(),
}))

const sampleResult: EmbeddingSearchResult = {
  id: 7,
  path: 'projects/research/Vector Search.md',
  mtime: 123456,
  content: 'Semantic search compares\n  normalized   embeddings locally.',
  model: 'openai/text-embedding-3-small',
  dimension: 1536,
  metadata: { startLine: 14, endLine: 29 },
  similarity: 0.846,
}

function renderPanel(initialState: {
  isExpanded: boolean
  mode: 'related' | 'lookup'
}) {
  const workspaceOn = jest.fn()
  const mockApp = {
    workspace: {
      on: workspaceOn,
      off: jest.fn(),
      getActiveFile: jest.fn(() => null),
      trigger: jest.fn(),
    },
    vault: {
      getAllLoadedFiles: jest.fn(() => []),
      getFileByPath: jest.fn(() => null),
    },
  } as unknown as App

  const settings = smartComposerSettingsSchema.parse({})
  const mockPlugin = {
    openSettings: jest.fn(),
    runVaultIndex: jest.fn(),
  } as unknown as SmartComposerPlugin
  const mockChatView = {} as unknown as ChatView
  const getRAGEngine = jest.fn(async () => ({}) as unknown as RAGEngine)

  ;(useApp as jest.Mock).mockReturnValue(mockApp)
  ;(useChatView as jest.Mock).mockReturnValue(mockChatView)
  ;(usePlugin as jest.Mock).mockReturnValue(mockPlugin)
  ;(useSettings as jest.Mock).mockReturnValue({
    settings,
    setSettings: jest.fn(),
  })
  ;(useRAG as jest.Mock).mockReturnValue({ getRAGEngine })

  const html = renderToStaticMarkup(
    <RelatedNotesPanel
      onAddResultToChat={jest.fn()}
      initialState={initialState}
    />,
  )

  return { html, workspaceOn, getRAGEngine }
}

describe('discoveryPanelUtils', () => {
  it('persists and restores panel expanded state and mode', () => {
    const backing = new Map<string, string>()
    const storage = {
      getItem: (key: string) => backing.get(key) ?? null,
      setItem: (key: string, value: string) => {
        backing.set(key, value)
      },
    }

    expect(loadDiscoveryPanelState(storage)).toEqual({
      isExpanded: false,
      mode: 'related',
    })

    saveDiscoveryPanelState({ isExpanded: true, mode: 'lookup' }, storage)
    expect(backing.get(DISCOVERY_PANEL_STORAGE_KEY)).toBeDefined()
    expect(loadDiscoveryPanelState(storage)).toEqual({
      isExpanded: true,
      mode: 'lookup',
    })
  })

  it('formats similarity percentages, wikilinks, titles, folders, snippets, and scopes', () => {
    expect(formatSimilarityPercent(0.846)).toBe('85%')
    expect(formatSimilarityPercent(1.2)).toBe('100%')
    expect(formatSimilarityPercent(-0.2)).toBe('0%')
    expect(formatSimilarityPercent(Number.NaN)).toBe('0%')

    expect(buildWikiLink('projects/research/Vector Search.md')).toBe(
      '[[projects/research/Vector Search]]',
    )
    expect(getNoteTitle('projects/research/Vector Search.md')).toBe(
      'Vector Search',
    )
    expect(getRelativeFolder('projects/research/Vector Search.md')).toBe(
      'projects/research',
    )
    expect(getRelativeFolder('Root Note.md')).toBe('')
    expect(truncateSnippet('  one\n\n  two   three  ', 10)).toBe('one two t…')

    expect(buildSearchScope(null)).toBeUndefined()
    expect(buildSearchScope({ type: 'folder', path: 'notes' })).toEqual({
      files: [],
      folders: ['notes'],
    })
    expect(buildSearchScope({ type: 'file', path: 'notes/a.md' })).toEqual({
      files: ['notes/a.md'],
      folders: [],
    })
  })
})

describe('RelatedNotesPanel and DiscoveryResultItem', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('renders a compact collapsed bar without mounting expanded search UI', () => {
    const { html, workspaceOn } = renderPanel({
      isExpanded: false,
      mode: 'related',
    })

    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('Related Notes')
    expect(html).not.toContain('smtcmp-discovery-body')
    expect(workspaceOn).not.toHaveBeenCalled()
  })

  it('renders mode switcher and Lookup search form when expanded in lookup mode', () => {
    const { html } = renderPanel({
      isExpanded: true,
      mode: 'lookup',
    })

    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('role="tablist"')
    expect(html).toContain('aria-label="Semantic search query"')
    expect(html).toContain('aria-label="Search filters"')
  })

  it('renders compact draggable result card with similarity score, line range, snippet, and Add to Chat button', () => {
    const html = renderToStaticMarkup(
      <ul>
        <DiscoveryResultItem
          result={sampleResult}
          onOpen={jest.fn()}
          onAddToChat={jest.fn()}
        />
      </ul>,
    )

    expect(html).toContain('draggable="true"')
    expect(html).toContain('Vector Search')
    expect(html).toContain('85%')
    expect(html).toContain('projects/research')
    expect(html).toContain('L14–29')
    expect(html).toContain(
      'Semantic search compares normalized embeddings locally.',
    )
    expect(html).toContain('aria-label="Add Vector Search to chat"')
  })
})
