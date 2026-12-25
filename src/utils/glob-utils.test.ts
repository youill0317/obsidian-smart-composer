import { minimatch } from 'minimatch'
import { TFile, Vault } from 'obsidian'

import {
  compileGlobPatterns,
  findFilesMatchingPatterns,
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
})
