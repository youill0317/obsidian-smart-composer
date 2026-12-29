import { TFile, WorkspaceLeaf } from 'obsidian'

import { ChatView } from './ChatView'
import { ChatProps } from './components/chat-view/Chat'
import { CHAT_VIEW_TYPE } from './constants'
import SmartComposerPlugin from './main'
import { smartComposerSettingsSchema } from './settings/schema/setting.types'
import { MentionableBlockData, MentionableFile } from './types/mentionable'
import { getMentionableBlockData } from './utils/obsidian'

jest.mock('react', () => {
  const actual = jest.requireActual<typeof import('react')>('react')
  return {
    __esModule: true,
    ...actual,
    default: actual,
  }
})

jest.mock(
  'obsidian',
  () => ({
    Plugin: class Plugin {
      app = {}
    },
    ItemView: class ItemView {
      leaf: unknown
      app: unknown = {}
      containerEl = { children: [{}, {}] }
      constructor(leaf: unknown) {
        this.leaf = leaf
      }
    },
    MarkdownView: class MarkdownView {},
    Modal: class Modal {},
    Platform: { isDesktop: true, isMobile: false },
    Notice: jest.fn(),
    TFile: class TFile {
      path: string
      name: string
      constructor(path = 'note.md') {
        this.path = path
        this.name = path.split('/').pop() ?? path
      }
    },
    requireApiVersion: jest.fn(() => false),
  }),
  { virtual: true },
)

const mockCreateRoot = jest.fn(() => ({
  render: jest.fn(),
  unmount: jest.fn(),
}))

jest.mock('react-dom/client', () => ({
  createRoot: () => mockCreateRoot(),
}))

jest.mock('./ApplyView', () => ({ ApplyView: jest.fn() }))
jest.mock('./components/chat-view/Chat', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('./components/modals/InstallerUpdateRequiredModal', () => ({
  InstallerUpdateRequiredModal: jest.fn(),
}))
jest.mock('./settings/SettingTab', () => ({
  SmartComposerSettingTab: jest.fn(),
}))
jest.mock('./core/mcp/mcpManager', () => ({
  McpManager: jest.fn(),
}))
jest.mock('./utils/obsidian', () => ({
  getMentionableBlockData: jest.fn(),
  openPluginSettings: jest.fn(),
}))

type MockLeaf = {
  view: unknown
  setViewState: jest.Mock<Promise<void>, [unknown]>
}

function createSampleBlock(content = 'selected text'): MentionableBlockData {
  const file = new TFile()
  return {
    content,
    file,
    startLine: 1,
    endLine: 3,
  }
}

function createSampleFileMentionable(path = 'docs/guide.md'): MentionableFile {
  const file = Object.assign(new TFile(), { path, name: 'guide.md' })
  return {
    type: 'file',
    file,
  }
}

function createPluginWithWorkspace(options: {
  activeMarkdownView?: { editor: Record<string, unknown> } | null
  initialLeaves?: MockLeaf[]
  rightLeaf?: MockLeaf | null
  onRevealLeaf?: jest.Mock<Promise<void>, [unknown]>
}) {
  const leaves: MockLeaf[] = [...(options.initialLeaves ?? [])]
  const revealLeaf =
    options.onRevealLeaf ??
    jest.fn<Promise<void>, [unknown]>().mockResolvedValue(undefined)
  const getRightLeaf = jest.fn(() => options.rightLeaf ?? null)

  const plugin = Object.create(
    SmartComposerPlugin.prototype,
  ) as SmartComposerPlugin
  const defaultSettings = smartComposerSettingsSchema.parse({})
  Object.defineProperty(plugin, 'settings', {
    get: () => defaultSettings,
    configurable: true,
  })
  plugin.settingsChangeListeners = []
  plugin.app = {
    workspace: {
      getActiveViewOfType: jest.fn(() => options.activeMarkdownView ?? null),
      getLeavesOfType: jest.fn((type: string) =>
        type === CHAT_VIEW_TYPE ? leaves : [],
      ),
      getRightLeaf,
      revealLeaf,
    },
  } as unknown as SmartComposerPlugin['app']

  return { plugin, leaves, revealLeaf, getRightLeaf }
}

function createChatViewWithSpies(plugin: SmartComposerPlugin) {
  const leaf = {
    view: null as unknown,
    setViewState: jest
      .fn<Promise<void>, [unknown]>()
      .mockResolvedValue(undefined),
  }
  const chatView = new ChatView(leaf as unknown as WorkspaceLeaf, plugin)
  const openNewChatSpy = jest.spyOn(chatView, 'openNewChat')
  const addSelectionToChatSpy = jest.spyOn(chatView, 'addSelectionToChat')
  const addMentionablesToChatSpy = jest.spyOn(chatView, 'addMentionablesToChat')
  const focusMessageSpy = jest.spyOn(chatView, 'focusMessage')
  leaf.view = chatView

  return {
    leaf,
    chatView,
    openNewChatSpy,
    addSelectionToChatSpy,
    addMentionablesToChatSpy,
    focusMessageSpy,
  }
}

describe('SmartComposerPlugin chat activation and ChatView initialChatProps', () => {
  const mockGetMentionableBlockData =
    getMentionableBlockData as jest.MockedFunction<
      typeof getMentionableBlockData
    >

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('attaches selectedBlock and focuses composer when openChatView(false) runs with an open ChatView, without setting plugin.initialChatProps', async () => {
    const selectedBlock = createSampleBlock('highlighted paragraph')
    mockGetMentionableBlockData.mockResolvedValue(selectedBlock)

    const { plugin, leaves, revealLeaf } = createPluginWithWorkspace({
      activeMarkdownView: { editor: {} },
    })
    const {
      leaf,
      addSelectionToChatSpy,
      addMentionablesToChatSpy,
      openNewChatSpy,
      focusMessageSpy,
    } = createChatViewWithSpies(plugin)
    leaves.push(leaf)

    let revealResolved = false
    revealLeaf.mockImplementation(async () => {
      await Promise.resolve()
      revealResolved = true
    })

    await plugin.openChatView(false)

    expect(revealResolved).toBe(true)
    expect(leaf.setViewState).toHaveBeenCalledWith({
      type: CHAT_VIEW_TYPE,
      active: true,
    })
    expect(addSelectionToChatSpy).toHaveBeenCalledTimes(1)
    expect(addSelectionToChatSpy).toHaveBeenCalledWith(selectedBlock)
    expect(addMentionablesToChatSpy).not.toHaveBeenCalled()
    expect(openNewChatSpy).not.toHaveBeenCalled()
    expect(revealLeaf).toHaveBeenCalledWith(leaf)
    expect(focusMessageSpy).toHaveBeenCalledTimes(1)
    expect(plugin.initialChatProps).toBeUndefined()
  })

  it('attaches initialMentionables when activateChatView runs on an open ChatView with openNewChat=false', async () => {
    const mentionables = [createSampleFileMentionable()]
    const { plugin, leaves, revealLeaf } = createPluginWithWorkspace({})
    const {
      leaf,
      addSelectionToChatSpy,
      addMentionablesToChatSpy,
      focusMessageSpy,
    } = createChatViewWithSpies(plugin)
    leaves.push(leaf)

    await plugin.activateChatView({ initialMentionables: mentionables }, false)

    expect(addSelectionToChatSpy).not.toHaveBeenCalled()
    expect(addMentionablesToChatSpy).toHaveBeenCalledTimes(1)
    expect(addMentionablesToChatSpy).toHaveBeenCalledWith(mentionables)
    expect(revealLeaf).toHaveBeenCalledWith(leaf)
    expect(focusMessageSpy).toHaveBeenCalledTimes(1)
    expect(plugin.initialChatProps).toBeUndefined()
  })

  it('opens a new chat with selectedBlock and focuses composer when openChatView(true) runs with an open ChatView', async () => {
    const selectedBlock = createSampleBlock('new chat selection')
    mockGetMentionableBlockData.mockResolvedValue(selectedBlock)

    const { plugin, leaves, revealLeaf } = createPluginWithWorkspace({
      activeMarkdownView: { editor: {} },
    })
    const { leaf, openNewChatSpy, addSelectionToChatSpy, focusMessageSpy } =
      createChatViewWithSpies(plugin)
    leaves.push(leaf)

    await plugin.openChatView(true)

    expect(openNewChatSpy).toHaveBeenCalledTimes(1)
    expect(openNewChatSpy).toHaveBeenCalledWith(selectedBlock)
    expect(addSelectionToChatSpy).not.toHaveBeenCalled()
    expect(revealLeaf).toHaveBeenCalledWith(leaf)
    expect(focusMessageSpy).toHaveBeenCalledTimes(1)
    expect(plugin.initialChatProps).toBeUndefined()
  })

  it('passes initialChatProps to a newly created ChatView, clears plugin.initialChatProps immediately, and focuses for both openNewChat=false and openNewChat=true', async () => {
    for (const openNewChat of [false, true]) {
      const selectedBlock = createSampleBlock(`block-${String(openNewChat)}`)
      const chatProps: ChatProps = { selectedBlock }

      let createdView: ChatView | null = null
      let focusSpy: jest.SpyInstance | null = null
      let pluginPropsRightAfterConstruction: ChatProps | undefined = chatProps

      const rightLeaf: MockLeaf = {
        view: null,
        setViewState: jest.fn(async (_state: unknown) => {
          createdView = new ChatView(
            rightLeaf as unknown as WorkspaceLeaf,
            plugin,
          )
          pluginPropsRightAfterConstruction = plugin.initialChatProps
          focusSpy = jest.spyOn(createdView, 'focusMessage')
          rightLeaf.view = createdView
          leaves.push(rightLeaf)
        }),
      }

      const { plugin, leaves, revealLeaf } = createPluginWithWorkspace({
        rightLeaf,
      })

      await plugin.activateChatView(chatProps, openNewChat)

      expect(createdView).not.toBeNull()
      if (!createdView) {
        throw new Error('Expected ChatView to be constructed')
      }
      const view = createdView as ChatView
      expect(
        (view as unknown as { initialChatProps?: ChatProps }).initialChatProps,
      ).toEqual(chatProps)
      expect(pluginPropsRightAfterConstruction).toBeUndefined()
      expect(plugin.initialChatProps).toBeUndefined()
      expect(revealLeaf).toHaveBeenCalledWith(rightLeaf)
      expect(focusSpy).toHaveBeenCalledTimes(1)

      await view.onOpen()
      expect(
        (view as unknown as { initialChatProps?: ChatProps }).initialChatProps,
      ).toBeUndefined()
    }
  })

  it('clears plugin.initialChatProps when getRightLeaf(false) returns null', async () => {
    const selectedBlock = createSampleBlock('should not leak')
    const { plugin, getRightLeaf } = createPluginWithWorkspace({
      rightLeaf: null,
    })

    await plugin.activateChatView({ selectedBlock }, false)

    expect(getRightLeaf).toHaveBeenCalledWith(false)
    expect(plugin.initialChatProps).toBeUndefined()
  })

  it('clears plugin.initialChatProps in finally when setViewState rejects', async () => {
    const selectedBlock = createSampleBlock('should not leak on error')
    const rightLeaf: MockLeaf = {
      view: null,
      setViewState: jest.fn().mockRejectedValue(new Error('setViewState boom')),
    }
    const { plugin } = createPluginWithWorkspace({ rightLeaf })

    await expect(
      plugin.activateChatView({ selectedBlock }, false),
    ).rejects.toThrow('setViewState boom')

    expect(plugin.initialChatProps).toBeUndefined()
  })

  it('clears plugin.initialChatProps in ChatView constructor so subsequent views do not inherit stale props', () => {
    const selectedBlock = createSampleBlock('one-time selection')
    const { plugin } = createPluginWithWorkspace({})
    plugin.initialChatProps = { selectedBlock }

    const leaf1 = {} as WorkspaceLeaf
    const leaf2 = {} as WorkspaceLeaf

    const firstView = new ChatView(leaf1, plugin)
    expect(plugin.initialChatProps).toBeUndefined()
    expect(
      (firstView as unknown as { initialChatProps?: ChatProps })
        .initialChatProps,
    ).toEqual({ selectedBlock })

    const secondView = new ChatView(leaf2, plugin)
    expect(
      (secondView as unknown as { initialChatProps?: ChatProps })
        .initialChatProps,
    ).toBeUndefined()
  })
})
