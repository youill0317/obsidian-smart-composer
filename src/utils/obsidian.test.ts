import { TFile, TFolder, Vault } from 'obsidian'

import {
  calculatePathDistanceFromSegments,
  getNestedFiles,
  insertTextIntoFileContent,
  isMarkdownFile,
} from './obsidian'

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

describe('isMarkdownFile and getNestedFiles', () => {
  function createMockFile(path: string): TFile {
    const file = Object.create(TFile.prototype) as TFile
    const name = path.split('/').pop() ?? path
    Object.assign(file, {
      path,
      name,
      basename: name.replace(/\.[^.]+$/, ''),
      extension: name.includes('.') ? (name.split('.').pop() ?? '') : '',
    })
    return file
  }

  function createMockFolder(
    path: string,
    children: (TFile | TFolder)[],
  ): TFolder {
    const folder = Object.create(TFolder.prototype) as TFolder
    const name = path.split('/').pop() ?? path
    Object.assign(folder, {
      path,
      name,
      children,
    })
    return folder
  }

  it('recognizes markdown files case-insensitively and rejects binary files', () => {
    expect(isMarkdownFile(createMockFile('note.md'))).toBe(true)
    expect(isMarkdownFile(createMockFile('NOTES/README.MD'))).toBe(true)
    expect(isMarkdownFile(createMockFile('assets/image.png'))).toBe(false)
    expect(isMarkdownFile(createMockFile('docs/report.pdf'))).toBe(false)
    expect(isMarkdownFile(createMockFile('LICENSE'))).toBe(false)
  })

  it('returns only nested markdown files and skips binary assets', () => {
    const rootNote = createMockFile('Project/Overview.md')
    const rootPdf = createMockFile('Project/Spec.pdf')
    const rootImage = createMockFile('Project/Diagram.png')
    const nestedNote = createMockFile('Project/Sub/Details.MD')
    const nestedAudio = createMockFile('Project/Sub/Recording.mp3')
    const subFolder = createMockFolder('Project/Sub', [nestedNote, nestedAudio])
    const rootFolder = createMockFolder('Project', [
      rootNote,
      rootPdf,
      rootImage,
      subFolder,
    ])

    const result = getNestedFiles(rootFolder, {} as Vault)

    expect(result).toEqual([rootNote, nestedNote])
  })
})
