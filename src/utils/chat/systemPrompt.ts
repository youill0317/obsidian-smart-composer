import { App, TFile } from 'obsidian'

import { ChatSystemPromptConfig } from '../../database/json/chat/types'
import { SmartComposerSettings } from '../../settings/schema/setting.types'
import { readTFileContent } from '../obsidian'

export const VAULT_AGENTS_FILE_PATH = 'AGENTS.md'

export function normalizeVaultFolderPath(folderPath: string): string {
  const normalized = folderPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '')
  return normalized === '.' ? '' : normalized
}

export function normalizeSystemPromptConfig(
  config?: ChatSystemPromptConfig,
): ChatSystemPromptConfig | undefined {
  if (!config) return undefined

  const disableBuiltInPrompt = config.disableBuiltInPrompt ? true : undefined
  switch (config.mode) {
    case 'preset': {
      const presetPath = config.presetPath?.trim()
      if (!presetPath) {
        return disableBuiltInPrompt
          ? { mode: 'default', disableBuiltInPrompt }
          : undefined
      }
      return {
        mode: 'preset',
        presetPath,
        ...(disableBuiltInPrompt ? { disableBuiltInPrompt } : {}),
      }
    }
    case 'custom':
      return {
        mode: 'custom',
        customPrompt: config.customPrompt ?? '',
        ...(disableBuiltInPrompt ? { disableBuiltInPrompt } : {}),
      }
    case 'off':
      return {
        mode: 'off',
        ...(disableBuiltInPrompt ? { disableBuiltInPrompt } : {}),
      }
    case 'default':
    default:
      return disableBuiltInPrompt
        ? { mode: 'default', disableBuiltInPrompt }
        : undefined
  }
}

export function isNonDefaultSystemPromptConfig(
  config?: ChatSystemPromptConfig,
): boolean {
  const normalized = normalizeSystemPromptConfig(config)
  if (!normalized) return false
  return (
    normalized.mode !== 'default' || Boolean(normalized.disableBuiltInPrompt)
  )
}

export function listSystemPromptPresetFiles(
  app: App,
  folderPath: string,
): TFile[] {
  const normalizedFolder = normalizeVaultFolderPath(folderPath)
  if (!normalizedFolder || typeof app.vault?.getMarkdownFiles !== 'function') {
    return []
  }

  const prefix = `${normalizedFolder}/`
  return app.vault
    .getMarkdownFiles()
    .filter((file) => file.path.startsWith(prefix))
    .sort((a, b) => a.path.localeCompare(b.path))
}

export function getPresetDisplayName(
  filePath: string,
  folderPath: string,
): string {
  const normalizedFolder = normalizeVaultFolderPath(folderPath)
  const prefix = normalizedFolder ? `${normalizedFolder}/` : ''
  const relative =
    prefix && filePath.startsWith(prefix)
      ? filePath.slice(prefix.length)
      : filePath
  return relative.replace(/\.md$/i, '')
}

function getVaultFile(app: App, filePath: string): TFile | null {
  const normalizedPath = filePath
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+/, '')
  if (!normalizedPath || !app.vault) return null

  if (typeof app.vault.getFileByPath === 'function') {
    return app.vault.getFileByPath(normalizedPath)
  }
  if (typeof app.vault.getAbstractFileByPath === 'function') {
    const abstractFile = app.vault.getAbstractFileByPath(normalizedPath)
    if (
      abstractFile &&
      (abstractFile instanceof TFile || !('children' in abstractFile))
    ) {
      return abstractFile as TFile
    }
  }
  return null
}

export function hasVaultMarkdownFile(app: App, filePath: string): boolean {
  return getVaultFile(app, filePath) !== null
}

export async function readVaultMarkdownFile(
  app: App,
  filePath: string,
): Promise<string | null> {
  const file = getVaultFile(app, filePath)
  if (!file) return null

  try {
    if (typeof app.workspace?.getLeavesOfType === 'function') {
      return await readTFileContent(file, app)
    }
    if (typeof app.vault?.cachedRead === 'function') {
      return await app.vault.cachedRead(file)
    }
    return null
  } catch {
    return null
  }
}

async function resolveDefaultCustomInstruction({
  app,
  settings,
}: {
  app: App
  settings: SmartComposerSettings
}): Promise<string | null> {
  const parts: string[] = []

  if (settings.chatOptions?.useVaultAgentsFile ?? true) {
    const agentsContent = await readVaultMarkdownFile(
      app,
      VAULT_AGENTS_FILE_PATH,
    )
    const trimmedAgents = agentsContent?.trim()
    if (trimmedAgents) {
      parts.push(trimmedAgents)
    }
  }

  const globalPrompt = settings.systemPrompt.trim()
  if (globalPrompt) {
    parts.push(globalPrompt)
  }

  return parts.length > 0 ? parts.join('\n\n') : null
}

export async function resolveCustomInstruction({
  app,
  settings,
  systemPromptConfig,
}: {
  app: App
  settings: SmartComposerSettings
  systemPromptConfig?: ChatSystemPromptConfig
}): Promise<string | null> {
  const mode = systemPromptConfig?.mode ?? 'default'

  switch (mode) {
    case 'off':
      return null
    case 'custom': {
      const customPrompt = systemPromptConfig?.customPrompt?.trim()
      return customPrompt ? customPrompt : null
    }
    case 'preset': {
      const presetPath = systemPromptConfig?.presetPath?.trim()
      if (presetPath) {
        const presetContent = await readVaultMarkdownFile(app, presetPath)
        if (presetContent !== null) {
          const trimmedPreset = presetContent.trim()
          return trimmedPreset ? trimmedPreset : null
        }
      }
      // Fallback cleanly to the default instruction chain if the preset file is missing.
      return resolveDefaultCustomInstruction({ app, settings })
    }
    case 'default':
    default:
      return resolveDefaultCustomInstruction({ app, settings })
  }
}
