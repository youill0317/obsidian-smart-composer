import { APPLY_VIEW_TYPE } from './constants'
import SmartComposerPlugin from './main'

jest.mock(
  'obsidian',
  () => ({
    Plugin: class Plugin {
      app = {}
    },
    Modal: class Modal {},
    Platform: { isDesktop: true, isMobile: false },
    Notice: jest.fn(),
    requireApiVersion: jest.fn(() => false),
  }),
  { virtual: true },
)

jest.mock('./ApplyView', () => ({ ApplyView: jest.fn() }))
jest.mock('./ChatView', () => ({ ChatView: jest.fn() }))
jest.mock('./components/modals/InstallerUpdateRequiredModal', () => ({
  InstallerUpdateRequiredModal: jest.fn(),
}))
jest.mock('./settings/SettingTab', () => ({
  SmartComposerSettingTab: jest.fn(),
}))
jest.mock('./core/mcp/mcpManager', () => ({
  McpManager: jest.fn(),
}))

function createPluginWithApplyLeaves(leaves: { detach: jest.Mock }[]) {
  const plugin = Object.create(
    SmartComposerPlugin.prototype,
  ) as SmartComposerPlugin
  const getLeavesOfType = jest.fn((type: string) =>
    type === APPLY_VIEW_TYPE ? leaves : [],
  )
  ;(plugin as unknown as { app: unknown }).app = {
    workspace: {
      getLeavesOfType,
    },
  }
  ;(
    plugin as unknown as { timeoutIds: ReturnType<typeof setTimeout>[] }
  ).timeoutIds = []
  return { plugin, getLeavesOfType }
}

describe('SmartComposerPlugin onunload ApplyView cleanup', () => {
  it('detaches all open APPLY_VIEW_TYPE leaves on onunload()', () => {
    const leaf1 = { detach: jest.fn() }
    const leaf2 = { detach: jest.fn() }
    const { plugin, getLeavesOfType } = createPluginWithApplyLeaves([
      leaf1,
      leaf2,
    ])

    plugin.onunload()

    expect(getLeavesOfType).toHaveBeenCalledWith(APPLY_VIEW_TYPE)
    expect(leaf1.detach).toHaveBeenCalledTimes(1)
    expect(leaf2.detach).toHaveBeenCalledTimes(1)
  })

  it('handles onunload() cleanly when no APPLY_VIEW_TYPE leaves are open', () => {
    const { plugin, getLeavesOfType } = createPluginWithApplyLeaves([])

    expect(() => plugin.onunload()).not.toThrow()
    expect(getLeavesOfType).toHaveBeenCalledWith(APPLY_VIEW_TYPE)
  })
})
