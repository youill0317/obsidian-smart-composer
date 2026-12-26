import { Menu, Notice, TAbstractFile, TFile, TFolder, Vault } from 'obsidian'

import {
  SettingsSetter,
  SmartComposerSettings,
} from '../settings/schema/setting.types'

import {
  buildExclusionPatternForPath,
  getVaultExclusionMatcher,
} from './glob-utils'

type ExclusionTarget = {
  file: TAbstractFile
  isFolder: boolean
  pattern: string
}

function toExclusionTarget(file: TAbstractFile): ExclusionTarget | null {
  const isFolder = file instanceof TFolder
  if (!isFolder && !(file instanceof TFile)) {
    return null
  }
  const pattern = buildExclusionPatternForPath(file.path, isFolder)
  if (!pattern) {
    return null
  }
  return { file, isFolder, pattern }
}

async function addExclusionPatterns(
  patterns: string[],
  setSettings: SettingsSetter,
) {
  await setSettings((current) => {
    const existing = new Set(current.ragOptions.excludePatterns)
    const nextPatterns = [...current.ragOptions.excludePatterns]
    for (const pattern of patterns) {
      if (!existing.has(pattern)) {
        existing.add(pattern)
        nextPatterns.push(pattern)
      }
    }
    return {
      ...current,
      ragOptions: {
        ...current.ragOptions,
        excludePatterns: nextPatterns,
      },
    }
  })
}

async function removeExclusionPatterns(
  patterns: string[],
  setSettings: SettingsSetter,
) {
  const toRemove = new Set(patterns)
  await setSettings((current) => ({
    ...current,
    ragOptions: {
      ...current.ragOptions,
      excludePatterns: current.ragOptions.excludePatterns.filter(
        (pattern) => !toRemove.has(pattern),
      ),
    },
  }))
}

export function populateFileExclusionMenu({
  menu,
  file,
  vault,
  settings,
  setSettings,
}: {
  menu: Menu
  file: TAbstractFile
  vault: Vault
  settings: SmartComposerSettings
  setSettings: SettingsSetter
}): void {
  const target = toExclusionTarget(file)
  if (!target) {
    return
  }

  const hasExactRule = settings.ragOptions.excludePatterns.includes(
    target.pattern,
  )
  if (hasExactRule) {
    menu.addItem((item) =>
      item
        .setTitle('Remove Smart Composer exclusion')
        .setIcon('eye')
        .setSection('action')
        .onClick(async () => {
          await removeExclusionPatterns([target.pattern], setSettings)
          new Notice(`Removed Smart Composer exclusion for ${target.file.path}`)
        }),
    )
    return
  }

  const matcher = getVaultExclusionMatcher(settings.ragOptions, vault)
  const isAlreadyExcluded = target.isFolder
    ? matcher.isFolderExcluded(target.file.path)
    : matcher.isExcluded(target.file.path)

  if (!isAlreadyExcluded) {
    menu.addItem((item) =>
      item
        .setTitle('Exclude from Smart Composer')
        .setIcon('eye-off')
        .setSection('action')
        .onClick(async () => {
          await addExclusionPatterns([target.pattern], setSettings)
          new Notice(`Excluded ${target.file.path} from Smart Composer`)
        }),
    )
  }
}

export function populateFilesExclusionMenu({
  menu,
  files,
  vault,
  settings,
  setSettings,
}: {
  menu: Menu
  files: TAbstractFile[]
  vault: Vault
  settings: SmartComposerSettings
  setSettings: SettingsSetter
}): void {
  const targets = files
    .map(toExclusionTarget)
    .filter((target): target is ExclusionTarget => target !== null)
  if (targets.length === 0) {
    return
  }

  const existingPatterns = new Set(settings.ragOptions.excludePatterns)
  const matcher = getVaultExclusionMatcher(settings.ragOptions, vault)

  const removable: ExclusionTarget[] = []
  const excludable: ExclusionTarget[] = []

  for (const target of targets) {
    if (existingPatterns.has(target.pattern)) {
      removable.push(target)
      continue
    }
    const isAlreadyExcluded = target.isFolder
      ? matcher.isFolderExcluded(target.file.path)
      : matcher.isExcluded(target.file.path)
    if (!isAlreadyExcluded) {
      excludable.push(target)
    }
  }

  if (excludable.length > 0) {
    menu.addItem((item) =>
      item
        .setTitle(
          excludable.length === 1
            ? 'Exclude from Smart Composer'
            : `Exclude ${excludable.length} items from Smart Composer`,
        )
        .setIcon('eye-off')
        .setSection('action')
        .onClick(async () => {
          await addExclusionPatterns(
            excludable.map((target) => target.pattern),
            setSettings,
          )
          new Notice(
            excludable.length === 1
              ? `Excluded ${excludable[0].file.path} from Smart Composer`
              : `Excluded ${excludable.length} items from Smart Composer`,
          )
        }),
    )
  }

  if (removable.length > 0) {
    menu.addItem((item) =>
      item
        .setTitle(
          removable.length === 1
            ? 'Remove Smart Composer exclusion'
            : `Remove Smart Composer exclusion (${removable.length})`,
        )
        .setIcon('eye')
        .setSection('action')
        .onClick(async () => {
          await removeExclusionPatterns(
            removable.map((target) => target.pattern),
            setSettings,
          )
          new Notice(
            removable.length === 1
              ? `Removed Smart Composer exclusion for ${removable[0].file.path}`
              : `Removed Smart Composer exclusion for ${removable.length} items`,
          )
        }),
    )
  }
}
