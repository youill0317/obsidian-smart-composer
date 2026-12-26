import { Minimatch } from 'minimatch'
import { TFile, Vault } from 'obsidian'

export type VaultExclusionOptions = {
  excludePatterns: string[]
  excludeHiddenFiles?: boolean
  respectObsidianIgnoreFilters?: boolean
}

export type VaultExclusionMatcher = {
  isExcluded: (filePath: string) => boolean
  isFolderExcluded: (folderPath: string) => boolean
}

type ObsidianIgnoreFilter =
  | { type: 'regex'; regex: RegExp }
  | { type: 'path'; normalizedPrefix: string }

type VaultWithConfig = Vault & {
  getConfig?: (key: string) => unknown
}

type CachedVaultExclusionEntry = {
  excludePatterns: string[]
  excludeHiddenFiles: boolean
  respectObsidianIgnoreFilters: boolean
  obsidianIgnoreFilters: string[]
  matcher: VaultExclusionMatcher
}

const vaultExclusionCache = new WeakMap<Vault, CachedVaultExclusionEntry>()
let fallbackExclusionCache: CachedVaultExclusionEntry | null = null

export const compileGlobPatterns = (patterns: string[]): Minimatch[] => {
  return patterns.map((pattern) => new Minimatch(pattern, { dot: true }))
}

export const matchesAnyGlob = (
  filePath: string,
  matchers: Minimatch[],
): boolean => {
  return matchers.some((matcher) => matcher.match(filePath))
}

export const escapeGlobPath = (path: string): string => {
  const escaped = path.replace(/[\\*?[\]{}()!+@]/g, '\\$&')
  return escaped.startsWith('#') ? `\\${escaped}` : escaped
}

export const buildExclusionPatternForPath = (
  path: string,
  isFolder: boolean,
): string | null => {
  const normalized = path.replace(/^\/+|\/+$/g, '')
  if (!normalized) {
    return null
  }
  const escaped = escapeGlobPath(normalized)
  return isFolder ? `${escaped}/**` : escaped
}

export const isHiddenPath = (filePath: string): boolean => {
  if (!filePath) {
    return false
  }
  return filePath
    .replace(/\\/g, '/')
    .split('/')
    .some(
      (segment) =>
        segment.length > 1 &&
        segment.startsWith('.') &&
        segment !== '.' &&
        segment !== '..',
    )
}

function parseObsidianIgnoreFilters(
  rawFilters: unknown,
): ObsidianIgnoreFilter[] {
  if (!Array.isArray(rawFilters)) {
    return []
  }

  const parsed: ObsidianIgnoreFilter[] = []
  for (const entry of rawFilters) {
    if (typeof entry !== 'string') {
      continue
    }
    const trimmed = entry.trim()
    if (!trimmed) {
      continue
    }

    if (trimmed.startsWith('/')) {
      const lastSlash = trimmed.lastIndexOf('/')
      if (lastSlash > 0) {
        const pattern = trimmed.slice(1, lastSlash)
        const rawFlags = trimmed.slice(lastSlash + 1)
        if (/^[dgimsuvy]*$/.test(rawFlags)) {
          try {
            // Strip stateful global/sticky flags so repeated .test() calls are deterministic.
            const safeFlags = rawFlags.replace(/[gy]/g, '')
            parsed.push({
              type: 'regex',
              regex: new RegExp(pattern, safeFlags),
            })
          } catch {
            // Ignore invalid regular expressions in userIgnoreFilters.
          }
          continue
        }
      }
    }

    const normalizedPrefix = trimmed
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '')
    if (normalizedPrefix) {
      parsed.push({
        type: 'path',
        normalizedPrefix,
      })
    }
  }

  return parsed
}

function readRawObsidianIgnoreFilters(vault?: Vault): string[] {
  if (!vault) {
    return []
  }
  const vaultWithConfig = vault as VaultWithConfig
  if (typeof vaultWithConfig.getConfig !== 'function') {
    return []
  }
  try {
    const rawFilters = vaultWithConfig.getConfig('userIgnoreFilters')
    if (!Array.isArray(rawFilters)) {
      return []
    }
    return rawFilters.filter(
      (entry): entry is string => typeof entry === 'string',
    )
  } catch {
    return []
  }
}

function matchesObsidianIgnoreFilters(
  filePath: string,
  filters: ObsidianIgnoreFilter[],
): boolean {
  if (filters.length === 0) {
    return false
  }
  const normalizedPath = filePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  for (const filter of filters) {
    if (filter.type === 'regex') {
      if (filter.regex.test(filePath)) {
        return true
      }
    } else if (
      normalizedPath === filter.normalizedPrefix ||
      normalizedPath.startsWith(`${filter.normalizedPrefix}/`)
    ) {
      return true
    }
  }
  return false
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false
    }
  }
  return true
}

function buildVaultExclusionMatcher(
  excludePatterns: string[],
  excludeHiddenFiles: boolean,
  rawObsidianIgnoreFilters: string[],
): VaultExclusionMatcher {
  const excludeMatchers = compileGlobPatterns(excludePatterns)
  const obsidianIgnoreFilters = parseObsidianIgnoreFilters(
    rawObsidianIgnoreFilters,
  )

  const isExcluded = (filePath: string): boolean => {
    if (!filePath) {
      return false
    }
    if (excludeHiddenFiles && isHiddenPath(filePath)) {
      return true
    }
    if (matchesAnyGlob(filePath, excludeMatchers)) {
      return true
    }
    if (
      obsidianIgnoreFilters.length > 0 &&
      matchesObsidianIgnoreFilters(filePath, obsidianIgnoreFilters)
    ) {
      return true
    }
    return false
  }

  const isFolderExcluded = (folderPath: string): boolean => {
    const normalized = folderPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!normalized) {
      return false
    }
    return isExcluded(normalized) || isExcluded(`${normalized}/`)
  }

  return {
    isExcluded,
    isFolderExcluded,
  }
}

export const createVaultExclusionMatcher = (
  options: VaultExclusionOptions,
  vault?: Vault,
): VaultExclusionMatcher => {
  const excludeHiddenFiles = options.excludeHiddenFiles ?? false
  const respectObsidianIgnoreFilters =
    options.respectObsidianIgnoreFilters ?? false
  const rawObsidianIgnoreFilters = respectObsidianIgnoreFilters
    ? readRawObsidianIgnoreFilters(vault)
    : []

  return buildVaultExclusionMatcher(
    options.excludePatterns,
    excludeHiddenFiles,
    rawObsidianIgnoreFilters,
  )
}

export const getVaultExclusionMatcher = (
  options: VaultExclusionOptions,
  vault?: Vault,
): VaultExclusionMatcher => {
  const excludeHiddenFiles = options.excludeHiddenFiles ?? false
  const respectObsidianIgnoreFilters =
    options.respectObsidianIgnoreFilters ?? false
  const rawObsidianIgnoreFilters = respectObsidianIgnoreFilters
    ? readRawObsidianIgnoreFilters(vault)
    : []
  const cached = vault ? vaultExclusionCache.get(vault) : fallbackExclusionCache

  if (
    cached &&
    cached.excludeHiddenFiles === excludeHiddenFiles &&
    cached.respectObsidianIgnoreFilters === respectObsidianIgnoreFilters &&
    areStringArraysEqual(cached.excludePatterns, options.excludePatterns) &&
    areStringArraysEqual(cached.obsidianIgnoreFilters, rawObsidianIgnoreFilters)
  ) {
    return cached.matcher
  }

  const matcher = buildVaultExclusionMatcher(
    options.excludePatterns,
    excludeHiddenFiles,
    rawObsidianIgnoreFilters,
  )

  const entry: CachedVaultExclusionEntry = {
    excludePatterns: [...options.excludePatterns],
    excludeHiddenFiles,
    respectObsidianIgnoreFilters,
    obsidianIgnoreFilters: [...rawObsidianIgnoreFilters],
    matcher,
  }

  if (vault) {
    vaultExclusionCache.set(vault, entry)
  } else {
    fallbackExclusionCache = entry
  }

  return matcher
}

export const findFilesMatchingPatterns = async (
  patterns: string[],
  vault: Vault,
): Promise<TFile[]> => {
  const matchers = compileGlobPatterns(patterns)
  const files = vault.getMarkdownFiles()
  return files.filter((file) => matchesAnyGlob(file.path, matchers))
}

export const findExcludedFiles = async (
  options: VaultExclusionOptions,
  vault: Vault,
): Promise<TFile[]> => {
  const matcher = createVaultExclusionMatcher(options, vault)
  const files = vault.getMarkdownFiles()
  return files.filter((file) => matcher.isExcluded(file.path))
}
