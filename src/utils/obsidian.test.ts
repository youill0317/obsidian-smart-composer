import { App, Editor, MarkdownFileInfo, TFile } from 'obsidian'

import {
  calculatePathDistanceFromSegments,
  getMentionableBlockData,
  insertTextIntoFileContent,
  openPluginSettings,
} from './obsidian'

it('inserts a voice note at the editor position without changing CRLF line endings', () => {
  const result = insertTextIntoFileContent('One\r\nTwo\r\nThree', {
    offset: 7,
    text: '## Summary\nA note',
  })
  expect(result).toBe('One\r\nTwo\r\n## Summary\r\nA note\r\nThree')
})

describe('getMentionableBlockData', () => {
  it('extracts selected lines from a MarkdownFileInfo view', async () => {
    const file = Object.create(TFile.prototype) as TFile
    Object.assign(file, {
      path: 'Notes/Test.md',
      name: 'Test.md',
      extension: 'md',
    })
    const editor = {
      getSelection: jest.fn(() => 'Line 2'),
      getCursor: jest.fn((which: 'from' | 'to') =>
        which === 'from' ? { line: 1, ch: 0 } : { line: 2, ch: 4 },
      ),
      getValue: jest.fn(() => 'Line 1\nLine 2\nLine 3\nLine 4'),
    } as unknown as Editor
    const fileInfo = { file } as MarkdownFileInfo

    await expect(getMentionableBlockData(editor, fileInfo)).resolves.toEqual({
      content: 'Line 2\nLine 3',
      file,
      startLine: 2,
      endLine: 3,
    })
  })

  it('returns null when MarkdownFileInfo has no file or selection is empty', async () => {
    const editorWithSelection = {
      getSelection: jest.fn(() => 'Selected'),
    } as unknown as Editor
    const editorWithoutSelection = {
      getSelection: jest.fn(() => ''),
    } as unknown as Editor
    const file = Object.create(TFile.prototype) as TFile

    await expect(
      getMentionableBlockData(editorWithSelection, {
        file: null,
      } as MarkdownFileInfo),
    ).resolves.toBeNull()
    await expect(
      getMentionableBlockData(editorWithoutSelection, {
        file,
      } as MarkdownFileInfo),
    ).resolves.toBeNull()
  })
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

describe('openPluginSettings', () => {
  it('opens settings before selecting the default smart-composer plugin tab', () => {
    const callOrder: string[] = []
    const open = jest.fn(() => {
      callOrder.push('open')
    })
    const openTabById = jest.fn((id: string) => {
      callOrder.push(`openTabById:${id}`)
    })
    const app = {
      setting: { open, openTabById },
    } as unknown as App

    openPluginSettings(app)

    expect(open).toHaveBeenCalledTimes(1)
    expect(openTabById).toHaveBeenCalledTimes(1)
    expect(openTabById).toHaveBeenCalledWith('smart-composer')
    expect(callOrder).toEqual(['open', 'openTabById:smart-composer'])
  })

  it('opens settings before selecting a custom plugin tab', () => {
    const callOrder: string[] = []
    const open = jest.fn(() => {
      callOrder.push('open')
    })
    const openTabById = jest.fn((id: string) => {
      callOrder.push(`openTabById:${id}`)
    })
    const app = {
      setting: { open, openTabById },
    } as unknown as App

    openPluginSettings(app, 'custom-plugin-id')

    expect(open).toHaveBeenCalledTimes(1)
    expect(openTabById).toHaveBeenCalledTimes(1)
    expect(openTabById).toHaveBeenCalledWith('custom-plugin-id')
    expect(callOrder).toEqual(['open', 'openTabById:custom-plugin-id'])
  })

  it('safely no-ops when app.setting is absent', () => {
    const app = {} as unknown as App

    expect(() => openPluginSettings(app)).not.toThrow()
  })
})
