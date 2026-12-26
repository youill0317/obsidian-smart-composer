import { TAbstractFile, TFile, TFolder } from 'obsidian'

import { Mentionable } from '../../types/mentionable'

import {
  filterContextMenuMentionables,
  mergeUniqueMentionables,
} from './mentionable'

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

function createMockFolder(path: string): TFolder {
  const folder = Object.create(TFolder.prototype) as TFolder
  const name = path.split('/').pop() ?? path
  Object.assign(folder, {
    path,
    name,
    children: [],
  })
  return folder
}

describe('filterContextMenuMentionables', () => {
  it('accepts a single Markdown file including case-insensitive extensions', () => {
    const lowerNote = createMockFile('Notes/Plan.md')
    const upperNote = createMockFile('Notes/README.MD')

    expect(filterContextMenuMentionables([lowerNote])).toEqual([
      { type: 'file', file: lowerNote },
    ])
    expect(filterContextMenuMentionables([upperNote])).toEqual([
      { type: 'file', file: upperNote },
    ])
  })

  it('accepts a single folder', () => {
    const folder = createMockFolder('Projects/Alpha')

    expect(filterContextMenuMentionables([folder])).toEqual([
      { type: 'folder', folder },
    ])
  })

  it('filters out non-Markdown files from single and multi-selections', () => {
    const pdf = createMockFile('Docs/Spec.pdf')
    const image = createMockFile('Assets/diagram.png')
    const canvas = createMockFile('Board.canvas')
    const noExt = createMockFile('LICENSE')
    const note = createMockFile('Notes/Overview.md')
    const folder = createMockFolder('Projects')

    expect(filterContextMenuMentionables([pdf, image, canvas, noExt])).toEqual(
      [],
    )
    expect(
      filterContextMenuMentionables([pdf, note, image, folder, canvas]),
    ).toEqual([
      { type: 'file', file: note },
      { type: 'folder', folder },
    ])
  })

  it('deduplicates repeated file and folder keys while preserving order', () => {
    const noteA = createMockFile('Notes/A.md')
    const noteADup = createMockFile('Notes/A.md')
    const folder = createMockFolder('Projects')
    const folderDup = createMockFolder('Projects')
    const noteB = createMockFile('Notes/B.md')
    const unknownTarget = { path: 'unknown', name: 'unknown' } as TAbstractFile

    expect(
      filterContextMenuMentionables([
        noteA,
        folder,
        noteADup,
        unknownTarget,
        noteB,
        folderDup,
      ]),
    ).toEqual([
      { type: 'file', file: noteA },
      { type: 'folder', folder },
      { type: 'file', file: noteB },
    ])
  })
})

describe('mergeUniqueMentionables', () => {
  it('merges new file and folder mentionables without duplicating existing keys', () => {
    const activeNote = createMockFile('Notes/Active.md')
    const noteA = createMockFile('Notes/A.md')
    const noteADup = createMockFile('Notes/A.md')
    const noteB = createMockFile('Notes/B.md')
    const folder = createMockFolder('Projects')

    const existing: Mentionable[] = [
      { type: 'current-file', file: activeNote },
      { type: 'file', file: noteA },
    ]

    const merged = mergeUniqueMentionables(existing, [
      { type: 'file', file: noteADup },
      { type: 'folder', folder },
      { type: 'file', file: noteB },
      { type: 'folder', folder: createMockFolder('Projects') },
    ])

    expect(merged).toEqual([
      { type: 'current-file', file: activeNote },
      { type: 'file', file: noteA },
      { type: 'folder', folder },
      { type: 'file', file: noteB },
    ])
  })

  it('keeps existing items unchanged when additions are empty or all duplicates', () => {
    const noteA = createMockFile('Notes/A.md')
    const existing: Mentionable[] = [{ type: 'file', file: noteA }]

    expect(mergeUniqueMentionables(existing, [])).toEqual(existing)
    expect(
      mergeUniqueMentionables(existing, [
        { type: 'file', file: createMockFile('Notes/A.md') },
      ]),
    ).toEqual(existing)
  })
})
