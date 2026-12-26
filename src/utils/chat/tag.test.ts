import { App, CachedMetadata, TFile } from 'obsidian'

import {
  getVaultTagsWithCounts,
  matchesTag,
  normalizeTag,
  resolveFilesForTags,
} from './tag'

function createMockMarkdownFile(path: string): TFile {
  const file = Object.create(TFile.prototype) as TFile
  const name = path.split('/').pop() ?? path
  Object.assign(file, {
    path,
    name,
    basename: name.replace(/\.md$/, ''),
    extension: 'md',
  })
  return file
}

function createMockApp(
  filesWithCache: { file: TFile; cache: CachedMetadata | null }[],
): App {
  const cacheMap = new Map<TFile, CachedMetadata | null>(
    filesWithCache.map(({ file, cache }) => [file, cache]),
  )
  return {
    vault: {
      getMarkdownFiles: jest.fn(() => filesWithCache.map(({ file }) => file)),
    },
    metadataCache: {
      getFileCache: jest.fn((file: TFile) => cacheMap.get(file) ?? null),
    },
  } as unknown as App
}

describe('tag helpers', () => {
  it('normalizes tags with leading # and trims trailing slashes', () => {
    expect(normalizeTag('project')).toBe('#project')
    expect(normalizeTag('#project/alpha/')).toBe('#project/alpha')
    expect(normalizeTag('  #Project/Beta  ')).toBe('#Project/Beta')
  })

  it('matches exact tags and nested subtags case-insensitively without prefix collisions', () => {
    expect(matchesTag('#Project', '#project')).toBe(true)
    expect(matchesTag('#project/alpha', '#project')).toBe(true)
    expect(matchesTag('#PROJECT/Alpha/Sub', '#project/alpha')).toBe(true)
    expect(matchesTag('#projects', '#project')).toBe(false)
    expect(matchesTag('#other', '#project')).toBe(false)
  })

  it('aggregates frontmatter and inline tags with deduplicated note counts including parent tags', () => {
    const noteA = createMockMarkdownFile('Notes/A.md')
    const noteB = createMockMarkdownFile('Notes/B.md')
    const noteC = createMockMarkdownFile('Notes/C.md')

    const app = createMockApp([
      {
        file: noteA,
        cache: {
          tags: [{ tag: '#project' }, { tag: '#project/alpha' }],
          frontmatter: { tags: ['project', 'research'] },
        } as unknown as CachedMetadata,
      },
      {
        file: noteB,
        cache: {
          frontmatter: { tags: ['Project/Beta'] },
        } as unknown as CachedMetadata,
      },
      {
        file: noteC,
        cache: {
          tags: [{ tag: '#projects' }],
        } as unknown as CachedMetadata,
      },
    ])

    const tags = getVaultTagsWithCounts(app)
    const countByTag = new Map(
      tags.map((item) => [item.tag.toLowerCase(), item.noteCount]),
    )

    expect(countByTag.get('#project')).toBe(2)
    expect(countByTag.get('#project/alpha')).toBe(1)
    expect(countByTag.get('#project/beta')).toBe(1)
    expect(countByTag.get('#research')).toBe(1)
    expect(countByTag.get('#projects')).toBe(1)
  })

  it('resolves deduplicated Markdown files for tags and nested subtags across frontmatter and body', () => {
    const noteA = createMockMarkdownFile('Notes/A.md')
    const noteB = createMockMarkdownFile('Notes/B.md')
    const noteC = createMockMarkdownFile('Notes/C.md')
    const noteD = createMockMarkdownFile('Notes/D.md')

    const app = createMockApp([
      {
        file: noteA,
        cache: {
          tags: [{ tag: '#project' }],
        } as unknown as CachedMetadata,
      },
      {
        file: noteB,
        cache: {
          frontmatter: { tags: ['PROJECT/Alpha'] },
        } as unknown as CachedMetadata,
      },
      {
        file: noteC,
        cache: {
          tags: [{ tag: '#projects' }],
        } as unknown as CachedMetadata,
      },
      {
        file: noteD,
        cache: null,
      },
    ])

    const resolved = resolveFilesForTags(app, ['#project', '#project/alpha'])
    expect(resolved.map((f) => f.path)).toEqual(['Notes/A.md', 'Notes/B.md'])
  })
})
