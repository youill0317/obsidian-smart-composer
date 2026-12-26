import { minimatch } from 'minimatch'
import { TFile, Vault } from 'obsidian'

import {
  buildExclusionPatternForPath,
  compileGlobPatterns,
  createVaultExclusionMatcher,
  escapeGlobPath,
  findExcludedFiles,
  findFilesMatchingPatterns,
  getVaultExclusionMatcher,
  isHiddenPath,
  matchesAnyGlob,
} from './glob-utils'

const SAMPLE_PATHS = [
  'README.md',
  'notes/daily/2024-01-01.md',
  'notes/daily/2025-05-10.md',
  'notes/2024/summary.md',
  'notes/2025/summary.md',
  'projects/alpha/docs/spec.md',
  'projects/beta/notes/meeting.md',
  'archive/old/note.md',
  'templates/daily.md',
  '#commented-name.md',
  'private/secrets.md',
  '',
]

function createMockVault(paths: string[]): Vault {
  const files = paths.map((path) => ({ path }) as unknown as TFile)
  return {
    getMarkdownFiles: () => files,
  } as unknown as Vault
}

describe('glob-utils', () => {
  it.each<[string, string[]]>([
    ['empty pattern array', []],
    ['empty pattern string', ['']],
    ['comment lines starting with #', ['# comment', '# **/*.md']],
    [
      'comment lines mixed with active patterns',
      ['# ignore this line', 'notes/**/*.md'],
    ],
    ['globstars', ['**/*.md', 'projects/**/notes/*.md']],
    [
      'brace expansions',
      ['{archive,templates}/**/*.md', 'notes/{2024,2025}/*.md'],
    ],
    ['negation patterns', ['!private/**']],
    [
      'combined realistic vault patterns',
      [
        '# auto-generated exclusions',
        'archive/**',
        '{templates,private}/**/*.md',
        'projects/**/docs/*.md',
      ],
    ],
  ])(
    'matches identically to top-level minimatch for %s',
    async (_label, patterns) => {
      const matchers = compileGlobPatterns(patterns)
      for (const path of SAMPLE_PATHS) {
        const expected = patterns.some((pattern) => minimatch(path, pattern))
        expect(matchesAnyGlob(path, matchers)).toBe(expected)
      }

      const vault = createMockVault(SAMPLE_PATHS)
      const matchedFiles = await findFilesMatchingPatterns(patterns, vault)
      const expectedPaths = SAMPLE_PATHS.filter((path) =>
        patterns.some((pattern) => minimatch(path, pattern)),
      )
      expect(matchedFiles.map((file) => file.path)).toEqual(expectedPaths)
    },
  )

  it('compiles glob patterns with dot: true so explicit globs match dot-paths', () => {
    const matcher = createVaultExclusionMatcher({
      excludePatterns: ['.trash/**', '**/.secret/*.md'],
      excludeHiddenFiles: false,
    })

    expect(matcher.isExcluded('.trash/old.md')).toBe(true)
    expect(matcher.isExcluded('notes/.secret/key.md')).toBe(true)
    expect(matcher.isExcluded('.obsidian/workspace.json')).toBe(false)
    expect(matcher.isExcluded('notes/public.md')).toBe(false)
  })

  it('blocks dot-files and dot-folders when excludeHiddenFiles is enabled', () => {
    expect(isHiddenPath('.trash/old.md')).toBe(true)
    expect(isHiddenPath('notes/.hidden.md')).toBe(true)
    expect(isHiddenPath('a/.b/c.md')).toBe(true)
    expect(isHiddenPath('notes/public.md')).toBe(false)
    expect(isHiddenPath('notes/v1.2/doc.md')).toBe(false)

    const matcher = createVaultExclusionMatcher({
      excludePatterns: [],
      excludeHiddenFiles: true,
    })
    expect(matcher.isExcluded('.trash/old.md')).toBe(true)
    expect(matcher.isExcluded('notes/.hidden.md')).toBe(true)
    expect(matcher.isFolderExcluded('.trash')).toBe(true)
    expect(matcher.isFolderExcluded('notes/.hidden')).toBe(true)
    expect(matcher.isExcluded('notes/public.md')).toBe(false)
    expect(matcher.isFolderExcluded('notes')).toBe(false)
    expect(matcher.isFolderExcluded('/')).toBe(false)
    expect(matcher.isFolderExcluded('')).toBe(false)
  })

  it('handles Obsidian userIgnoreFilters for both regex and plain path strings', () => {
    const getConfig = jest.fn(() => [
      'Private/Journal',
      'Templates/',
      '/\\.tmp$/',
      '/^Secret\\//i',
      '/draft/g',
      '/[invalid-regex/',
    ])
    const vault = {
      getConfig,
    } as unknown as Vault

    const disabledMatcher = createVaultExclusionMatcher(
      {
        excludePatterns: [],
        respectObsidianIgnoreFilters: false,
      },
      vault,
    )
    expect(getConfig).not.toHaveBeenCalled()
    expect(disabledMatcher.isExcluded('Private/Journal/entry.md')).toBe(false)

    const matcher = createVaultExclusionMatcher(
      {
        excludePatterns: [],
        respectObsidianIgnoreFilters: true,
      },
      vault,
    )
    expect(getConfig).toHaveBeenCalledWith('userIgnoreFilters')

    // Plain path filters match exact path and descendants on path-segment boundaries.
    expect(matcher.isExcluded('Private/Journal/entry.md')).toBe(true)
    expect(matcher.isFolderExcluded('Private/Journal')).toBe(true)
    expect(matcher.isExcluded('Private/Journal2/entry.md')).toBe(false)
    expect(matcher.isExcluded('Templates/daily.md')).toBe(true)
    expect(matcher.isExcluded('Templates2/daily.md')).toBe(false)

    // Regex filters match with flags and remain deterministic across repeated calls.
    expect(matcher.isExcluded('notes/cache.tmp')).toBe(true)
    expect(matcher.isExcluded('secret/plan.md')).toBe(true)
    expect(matcher.isFolderExcluded('secret')).toBe(true)
    expect(matcher.isExcluded('notes/draft-1.md')).toBe(true)
    expect(matcher.isExcluded('notes/draft-1.md')).toBe(true)
    expect(matcher.isExcluded('notes/final.md')).toBe(false)
  })

  it('escapes glob metacharacters in file and folder paths', () => {
    const trickyFile = 'Projects [2025]/Client (A+B)/#1 {a,b}*?.md'
    const escapedFile = escapeGlobPath(trickyFile)
    const filePattern = buildExclusionPatternForPath(trickyFile, false)
    expect(filePattern).toBe(escapedFile)

    const fileMatcher = createVaultExclusionMatcher({
      excludePatterns: [filePattern ?? ''],
    })
    expect(fileMatcher.isExcluded(trickyFile)).toBe(true)
    expect(fileMatcher.isExcluded('Projects 2/Client A/other.md')).toBe(false)

    const leadingHashFile = '#todo.md'
    const hashPattern = buildExclusionPatternForPath(leadingHashFile, false)
    const hashMatcher = createVaultExclusionMatcher({
      excludePatterns: [hashPattern ?? ''],
    })
    expect(hashMatcher.isExcluded(leadingHashFile)).toBe(true)

    const trickyFolder = 'Archive {2024,2025}/[Drafts]'
    const folderPattern = buildExclusionPatternForPath(trickyFolder, true)
    expect(folderPattern).toBe('Archive \\{2024,2025\\}/\\[Drafts\\]/**')
    const folderMatcher = createVaultExclusionMatcher({
      excludePatterns: [folderPattern ?? ''],
    })
    expect(folderMatcher.isExcluded(`${trickyFolder}/note.md`)).toBe(true)
    expect(folderMatcher.isFolderExcluded(trickyFolder)).toBe(true)
    expect(buildExclusionPatternForPath('/', true)).toBeNull()
    expect(buildExclusionPatternForPath('', true)).toBeNull()
  })

  it('memoizes getVaultExclusionMatcher while invalidating immediately on live Obsidian userIgnoreFilters changes', () => {
    const ignoreFilters = ['ObsidianIgnored']
    const getConfig = jest.fn(() => ignoreFilters)
    const vault = { getConfig } as unknown as Vault

    const disabled1 = getVaultExclusionMatcher(
      {
        excludePatterns: ['Private/**'],
        excludeHiddenFiles: true,
        respectObsidianIgnoreFilters: false,
      },
      vault,
    )
    const disabled2 = getVaultExclusionMatcher(
      {
        excludePatterns: ['Private/**'],
        excludeHiddenFiles: true,
        respectObsidianIgnoreFilters: false,
      },
      vault,
    )
    expect(disabled2).toBe(disabled1)
    expect(getConfig).not.toHaveBeenCalled()

    const matcher1 = getVaultExclusionMatcher(
      {
        excludePatterns: ['Private/**'],
        excludeHiddenFiles: true,
        respectObsidianIgnoreFilters: true,
      },
      vault,
    )
    const matcher2 = getVaultExclusionMatcher(
      {
        excludePatterns: ['Private/**'],
        excludeHiddenFiles: true,
        respectObsidianIgnoreFilters: true,
      },
      vault,
    )

    expect(matcher2).toBe(matcher1)
    expect(matcher1.isExcluded('ObsidianIgnored/note.md')).toBe(true)
    expect(matcher1.isExcluded('NewlyIgnored/note.md')).toBe(false)

    // Mutate Obsidian's userIgnoreFilters in place without changing Smart Composer settings.
    ignoreFilters.push('NewlyIgnored')

    const matcher3 = getVaultExclusionMatcher(
      {
        excludePatterns: ['Private/**'],
        excludeHiddenFiles: true,
        respectObsidianIgnoreFilters: true,
      },
      vault,
    )
    expect(matcher3).not.toBe(matcher1)
    expect(matcher3.isExcluded('NewlyIgnored/note.md')).toBe(true)

    // Removing a filter in Obsidian also takes effect immediately.
    ignoreFilters.splice(0, ignoreFilters.length)

    const matcher4 = getVaultExclusionMatcher(
      {
        excludePatterns: ['Private/**'],
        excludeHiddenFiles: true,
        respectObsidianIgnoreFilters: true,
      },
      vault,
    )
    expect(matcher4).not.toBe(matcher3)
    expect(matcher4.isExcluded('ObsidianIgnored/note.md')).toBe(false)
    expect(matcher4.isExcluded('NewlyIgnored/note.md')).toBe(false)
  })

  it('findExcludedFiles returns all files blocked by globs, hidden paths, and Obsidian ignore filters', async () => {
    const paths = [
      'notes/keep.md',
      'Private/secret.md',
      '.trash/deleted.md',
      'Ignored/draft.md',
    ]
    const vault = createMockVault(paths)
    ;(vault as unknown as { getConfig?: (key: string) => unknown }).getConfig =
      jest.fn(() => ['Ignored'])

    const excluded = await findExcludedFiles(
      {
        excludePatterns: ['Private/**'],
        excludeHiddenFiles: true,
        respectObsidianIgnoreFilters: true,
      },
      vault,
    )

    expect(excluded.map((file) => file.path)).toEqual([
      'Private/secret.md',
      '.trash/deleted.md',
      'Ignored/draft.md',
    ])
  })
})
