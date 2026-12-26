import clsx from 'clsx'
import { Wrench } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { useApp } from '../../../contexts/app-context'
import { usePlugin } from '../../../contexts/plugin-context'
import { useSettings } from '../../../contexts/settings-context'
import { useTools } from '../../../contexts/tools-context'
import { McpSectionModal } from '../../modals/McpSectionModal'

import { ComposerBadge } from './ComposerBadge'

export default function ToolBadge() {
  const plugin = usePlugin()
  const app = useApp()
  const { settings, setSettings } = useSettings()
  const toolManager = useTools()

  const [toolCount, setToolCount] = useState(0)

  const handleBadgeClick = useCallback(() => {
    new McpSectionModal(app, plugin).open()
  }, [plugin, app])

  const handleToolToggle = useCallback(() => {
    setSettings((current) => ({
      ...current,
      chatOptions: {
        ...current.chatOptions,
        enableTools: !current.chatOptions.enableTools,
      },
    }))
  }, [setSettings])

  useEffect(() => {
    let cancelled = false
    const refresh = async () => {
      try {
        const tools = await toolManager.listAvailableTools()
        if (!cancelled) setToolCount(tools.length)
      } catch {
        if (!cancelled) setToolCount(0)
      }
    }
    void refresh()
    let unsubscribe: (() => void) | undefined
    void plugin
      .getMcpManager()
      .then((manager) => {
        if (!cancelled) {
          unsubscribe = manager.subscribeServersChange(() => {
            void refresh()
          })
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
      unsubscribe?.()
    }
  }, [
    toolManager,
    plugin,
    settings.cli,
    settings.mcp,
    settings.chatOptions.enableVaultTools,
  ])

  return (
    <ComposerBadge
      onClick={handleBadgeClick}
      visibilityToggle={{
        isVisible: settings.chatOptions.enableTools,
        onToggle: handleToolToggle,
        ariaLabel: 'Enable tools',
      }}
    >
      <span className="smtcmp-chat-user-input-file-badge-name">
        <Wrench
          size={12}
          className="smtcmp-chat-user-input-file-badge-name-icon"
          aria-hidden="true"
        />
        <span
          className={clsx(
            !settings.chatOptions.enableTools && 'smtcmp-excluded-content',
          )}
        >
          Tools ({toolCount})
        </span>
      </span>
    </ComposerBadge>
  )
}
