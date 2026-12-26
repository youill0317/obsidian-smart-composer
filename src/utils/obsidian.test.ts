import { App, MarkdownView, TFile } from 'obsidian'

import {
  calculatePathDistanceFromSegments,
  getOpenMarkdownViewMap,
  insertTextIntoFileContent,
  readMultipleTFiles,
} from './obsidian'

function createMockFile(path: string): TFile {
  return Object.assign(Object.create(TFile.prototype), {
    path,
    stat: { ctime: 0, mtime: 0, size: 10 },
  }) as TFile
}

function createMockMarkdownView(file: TFile, content: string): MarkdownView {
  return Object.assign(Object.create(MarkdownView.prototype), {
    file,
    getViewData: jest.fn(() => content),
  }) as MarkdownView
}

it('inserts a voice note at the editor position without changing CRLF line endings', () => {
  const result = insertTextIntoFileContent('One\r\nTwo\r\nThree', {
    offset: 7,
    text: '## Summary\nA note',
  })
  expect(result).toBe('One\r\nTwo\r\n## Summary\r\nA note\r\nThree')
})

describe('calculatePathDistanceFromSegments', () => {
  it('returns null for different top-level folders including prefix collisions', () => {
    expect(
      calculatePathDistanceFromSegments(
        'Projects/Alpha/a.md'.split('/'),
        'Archive/Alpha/a.md',
      ),
    ).toBeNull()
    expect(
      calculatePathDistanceFromSegments(
        'Projects/Alpha/a.md'.split('/'),
        'Projects2/Alpha/a.md',
      ),
    ).toBeNull()
    expect(
      calculatePathDistanceFromSegments('root1.md'.split('/'), 'root2.md'),
    ).toBeNull()
  })

  it('calculates exact tree distance for files and folders sharing a top-level folder', () => {
    expect(
      calculatePathDistanceFromSegments(
        'Projects/Alpha/a.md'.split('/'),
        'Projects/Alpha/b.md',
      ),
    ).toBe(2)
    expect(
      calculatePathDistanceFromSegments(
        'Projects/Alpha/a.md'.split('/'),
        'Projects/Alpha',
      ),
    ).toBe(1)
    expect(
      calculatePathDistanceFromSegments(
        'Projects/Alpha/specs/a.md'.split('/'),
        'Projects/Beta/b.md',
      ),
    ).toBe(5)
    expect(
      calculatePathDistanceFromSegments(
        'Projects/Alpha/a.md'.split('/'),
        'Projects/Alpha/a.md',
      ),
    ).toBe(0)
  })

  it('handles ancestor folders, sibling subtrees, prefix collisions, and empty inputs', () => {
    const baseSegments = 'Projects/Alpha/specs/overview.md'.split('/')
    const cases: [string, number | null][] = [
      ['Projects', 3],
      ['Projects/Alpha', 2],
      ['Projects/Alpha/specs', 1],
      ['Projects/Alpha/specs/details.md', 2],
      ['Projects/Beta/plan.md', 5],
      ['Projects2/Alpha/specs/overview.md', null],
      ['Other/note.md', null],
      ['note.md', null],
      ['', null],
    ]

    for (const [target, expected] of cases) {
      expect(calculatePathDistanceFromSegments(baseSegments, target)).toBe(
        expected,
      )
    }
    expect(calculatePathDistanceFromSegments([], 'Projects/a.md')).toBeNull()
  })
})

describe('getOpenMarkdownViewMap and readMultipleTFiles', () => {
  it('scans open markdown leaves once per batch and prefers unsaved editor buffers', async () => {
    const fileA = createMockFile('notes/a.md')
    const fileB = createMockFile('notes/b.md')
    const fileC = createMockFile('notes/c.md')
    const firstLeafView = createMockMarkdownView(fileB, 'unsaved draft B')
    const duplicateLeafView = createMockMarkdownView(fileB, 'older duplicate B')

    const getLeavesOfType = jest.fn(() => [
      { view: {} },
      { view: firstLeafView },
      { view: duplicateLeafView },
    ])
    const cachedRead = jest.fn(async (file: TFile) => `disk:${file.path}`)
    const app = {
      vault: { cachedRead },
      workspace: { getLeavesOfType },
    } as unknown as App

    const openViews = getOpenMarkdownViewMap(app)
    expect(openViews.size).toBe(1)
    expect(openViews.get('notes/b.md')).toBe(firstLeafView)
    expect(getLeavesOfType).toHaveBeenCalledTimes(1)

    getLeavesOfType.mockClear()
    const contents = await readMultipleTFiles([fileA, fileB, fileC], app)
    expect(contents).toEqual([
      'disk:notes/a.md',
      'unsaved draft B',
      'disk:notes/c.md',
    ])
    expect(getLeavesOfType).toHaveBeenCalledTimes(1)
    expect(cachedRead).toHaveBeenCalledTimes(2)
    expect(cachedRead).toHaveBeenCalledWith(fileA)
    expect(cachedRead).toHaveBeenCalledWith(fileC)
  })

  it('returns empty array without scanning workspace leaves when given no files', async () => {
    const getLeavesOfType = jest.fn(() => [])
    const cachedRead = jest.fn()
    const app = {
      vault: { cachedRead },
      workspace: { getLeavesOfType },
    } as unknown as App

    await expect(readMultipleTFiles([], app)).resolves.toEqual([])
    expect(getLeavesOfType).not.toHaveBeenCalled()
    expect(cachedRead).not.toHaveBeenCalled()
  })
})
