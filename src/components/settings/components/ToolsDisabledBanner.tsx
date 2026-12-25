import { AlertTriangle } from 'lucide-react'

import { useSettings } from '../../../contexts/settings-context'
import { ObsidianButton } from '../../common/ObsidianButton'

export function ToolsDisabledBanner() {
  const { settings, setSettings } = useSettings()

  if (settings.chatOptions.enableTools) {
    return null
  }

  const handleEnableTools = () => {
    void setSettings((current) => ({
      ...current,
      chatOptions: {
        ...current.chatOptions,
        enableTools: true,
      },
    }))
  }

  return (
    <div className="smtcmp-tools-disabled-banner" role="status">
      <div className="smtcmp-tools-disabled-banner-text">
        <AlertTriangle size={16} aria-hidden="true" />
        <span>Tools are currently disabled in Chat settings</span>
      </div>
      <ObsidianButton text="Enable Tools" onClick={handleEnableTools} cta />
    </div>
  )
}
