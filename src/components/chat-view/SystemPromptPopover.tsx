import * as Popover from '@radix-ui/react-popover'
import clsx from 'clsx'
import { AlertTriangle, Check, SlidersHorizontal } from 'lucide-react'
import { TFile } from 'obsidian'
import { useCallback, useEffect, useMemo, useState } from 'react'

import { useApp } from '../../contexts/app-context'
import { useSettings } from '../../contexts/settings-context'
import {
  ChatSystemPromptConfig,
  ChatSystemPromptMode,
} from '../../database/json/chat/types'
import {
  getPresetDisplayName,
  hasVaultMarkdownFile,
  isNonDefaultSystemPromptConfig,
  listSystemPromptPresetFiles,
  normalizeSystemPromptConfig,
} from '../../utils/chat/systemPrompt'

type SystemPromptPopoverProps = {
  value?: ChatSystemPromptConfig
  onChange: (nextConfig?: ChatSystemPromptConfig) => void
}

export function getSystemPromptSummaryLabel(
  config: ChatSystemPromptConfig | undefined,
  systemPromptsFolder: string,
): string {
  const mode = config?.mode ?? 'default'
  switch (mode) {
    case 'preset':
      return config?.presetPath
        ? `System Prompt: ${getPresetDisplayName(config.presetPath, systemPromptsFolder)}`
        : 'System Prompt: Default'
    case 'custom':
      return 'System Prompt: Custom'
    case 'off':
      return 'System Prompt: Off'
    case 'default':
    default:
      return config?.disableBuiltInPrompt
        ? 'System Prompt: Default (built-in off)'
        : 'System Prompt'
  }
}

export function SystemPromptPopover({
  value,
  onChange,
}: SystemPromptPopoverProps) {
  const app = useApp()
  const { settings } = useSettings()
  const [open, setOpen] = useState(false)
  const [presetFiles, setPresetFiles] = useState<TFile[]>([])

  const systemPromptsFolder = settings.chatOptions?.systemPromptsFolder ?? ''
  const mode: ChatSystemPromptMode = value?.mode ?? 'default'
  const disableBuiltInPrompt = Boolean(value?.disableBuiltInPrompt)
  const isActive = isNonDefaultSystemPromptConfig(value)

  const refreshPresets = useCallback(() => {
    setPresetFiles(listSystemPromptPresetFiles(app, systemPromptsFolder))
  }, [app, systemPromptsFolder])

  useEffect(() => {
    if (open) {
      refreshPresets()
    }
  }, [open, refreshPresets])

  const isPresetMissing = useMemo(() => {
    if (!open || mode !== 'preset' || !value?.presetPath) {
      return false
    }
    return !hasVaultMarkdownFile(app, value.presetPath)
  }, [app, mode, open, value?.presetPath])

  const emitChange = useCallback(
    (next: ChatSystemPromptConfig) => {
      onChange(normalizeSystemPromptConfig(next))
    },
    [onChange],
  )

  const handleSelectMode = useCallback(
    (nextMode: ChatSystemPromptMode) => {
      if (nextMode === 'custom') {
        emitChange({
          mode: 'custom',
          customPrompt: value?.customPrompt ?? '',
          disableBuiltInPrompt,
        })
        return
      }
      emitChange({
        mode: nextMode,
        disableBuiltInPrompt,
      })
      setOpen(false)
    },
    [disableBuiltInPrompt, emitChange, value?.customPrompt],
  )

  const handleSelectPreset = useCallback(
    (presetPath: string) => {
      emitChange({
        mode: 'preset',
        presetPath,
        disableBuiltInPrompt,
      })
      setOpen(false)
    },
    [disableBuiltInPrompt, emitChange],
  )

  const handleCustomPromptChange = useCallback(
    (customPrompt: string) => {
      emitChange({
        mode: 'custom',
        customPrompt,
        disableBuiltInPrompt,
      })
    },
    [disableBuiltInPrompt, emitChange],
  )

  const handleToggleBuiltInPrompt = useCallback(
    (useBuiltIn: boolean) => {
      emitChange({
        mode,
        presetPath: value?.presetPath,
        customPrompt: value?.customPrompt,
        disableBuiltInPrompt: !useBuiltIn,
      })
    },
    [emitChange, mode, value?.customPrompt, value?.presetPath],
  )

  const triggerLabel = getSystemPromptSummaryLabel(value, systemPromptsFolder)

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={clsx('clickable-icon', isActive && 'is-active')}
          aria-label="System Prompt"
          title={triggerLabel}
        >
          <SlidersHorizontal size={18} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="smtcmp-popover smtcmp-system-prompt-popover"
          align="end"
          sideOffset={6}
          collisionPadding={8}
        >
          <div className="smtcmp-system-prompt-popover-header">
            <span>System prompt</span>
          </div>

          {isPresetMissing && value?.presetPath && (
            <div role="status" className="smtcmp-system-prompt-popover-notice">
              <AlertTriangle size={14} aria-hidden="true" />
              <span className="smtcmp-system-prompt-popover-notice-text">
                Preset &ldquo;
                {getPresetDisplayName(value.presetPath, systemPromptsFolder)}
                &rdquo; was not found. Using default instructions.
              </span>
              <button
                type="button"
                className="smtcmp-system-prompt-popover-reset"
                onClick={() => handleSelectMode('default')}
              >
                Reset
              </button>
            </div>
          )}

          <div
            role="radiogroup"
            aria-label="System prompt mode"
            className="smtcmp-system-prompt-popover-options"
          >
            <button
              type="button"
              role="radio"
              aria-checked={mode === 'default'}
              className={clsx(
                'smtcmp-system-prompt-popover-option',
                mode === 'default' && 'is-selected',
              )}
              onClick={() => handleSelectMode('default')}
            >
              <span className="smtcmp-system-prompt-popover-option-check">
                {mode === 'default' && <Check size={14} aria-hidden="true" />}
              </span>
              <span className="smtcmp-system-prompt-popover-option-label">
                Default
              </span>
            </button>

            {presetFiles.length > 0 && (
              <div className="smtcmp-system-prompt-popover-section">
                <div className="smtcmp-system-prompt-popover-section-label">
                  Presets
                </div>
                <div className="smtcmp-system-prompt-popover-presets">
                  {presetFiles.map((file) => {
                    const isSelected =
                      mode === 'preset' && value?.presetPath === file.path
                    const displayName = getPresetDisplayName(
                      file.path,
                      systemPromptsFolder,
                    )
                    return (
                      <button
                        key={file.path}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        title={file.path}
                        className={clsx(
                          'smtcmp-system-prompt-popover-option',
                          isSelected && 'is-selected',
                        )}
                        onClick={() => handleSelectPreset(file.path)}
                      >
                        <span className="smtcmp-system-prompt-popover-option-check">
                          {isSelected && <Check size={14} aria-hidden="true" />}
                        </span>
                        <span className="smtcmp-system-prompt-popover-option-label">
                          {displayName}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <button
              type="button"
              role="radio"
              aria-checked={mode === 'custom'}
              className={clsx(
                'smtcmp-system-prompt-popover-option',
                mode === 'custom' && 'is-selected',
              )}
              onClick={() => handleSelectMode('custom')}
            >
              <span className="smtcmp-system-prompt-popover-option-check">
                {mode === 'custom' && <Check size={14} aria-hidden="true" />}
              </span>
              <span className="smtcmp-system-prompt-popover-option-label">
                Custom
              </span>
            </button>

            {mode === 'custom' && (
              <div className="smtcmp-system-prompt-popover-custom">
                <textarea
                  aria-label="Custom system prompt for this chat"
                  className="smtcmp-system-prompt-popover-textarea"
                  rows={4}
                  placeholder="Enter instructions for this chat..."
                  value={value?.customPrompt ?? ''}
                  onChange={(e) => handleCustomPromptChange(e.target.value)}
                />
              </div>
            )}

            <button
              type="button"
              role="radio"
              aria-checked={mode === 'off'}
              className={clsx(
                'smtcmp-system-prompt-popover-option',
                mode === 'off' && 'is-selected',
              )}
              onClick={() => handleSelectMode('off')}
            >
              <span className="smtcmp-system-prompt-popover-option-check">
                {mode === 'off' && <Check size={14} aria-hidden="true" />}
              </span>
              <span className="smtcmp-system-prompt-popover-option-label">
                Off
              </span>
            </button>
          </div>

          <div className="smtcmp-system-prompt-popover-footer">
            <label className="smtcmp-system-prompt-popover-toggle">
              <input
                type="checkbox"
                checked={!disableBuiltInPrompt}
                onChange={(e) => handleToggleBuiltInPrompt(e.target.checked)}
              />
              <span className="smtcmp-system-prompt-popover-toggle-text">
                <span>Built-in editing prompt</span>
                <span className="smtcmp-system-prompt-popover-toggle-desc">
                  Conciseness and &lt;smtcmp_block&gt; rules
                </span>
              </span>
            </label>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
