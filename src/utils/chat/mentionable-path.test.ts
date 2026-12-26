import { TFile, TFolder } from 'obsidian'

import { Mentionable } from '../../types/mentionable'

import { getMentionableKey, serializeMentionable } from './mentionable'
import {
  getMentionableDisambiguators,
  getMentionableFullPath,
  getParentFolderPath,
} from './mentionable-path'

function makeFile(filePath: string): TFile {
  const name = filePath.split('/').pop() ?? filePath
  return { name, path: filePath } as TFile
}

function makeFolder(folderPath: string): TFolder {
  const name = folderPath.split('/').pop() ?? folderPath
  return { name, path: folderPath } as TFolder
}

function keyOf(mentionable: Mentionable): string {
  return getMentionableKey(serializeMentionable(mentionable))
}

describe('getParentFolderPath', () => {
  it('returns empty string for vault-root paths and empty strings', () => {
    expect(getParentFolderPath('README.md')).toBe('')
    expect(getParentFolderPath('/README.md')).toBe('')
    expect(getParentFolderPath('')).toBe('')
  })

  it('returns parent folder path for nested paths', () => {
    expect(getParentFolderPath('alpha/README.md')).toBe('alpha')
    expect(getParentFolderPath('projects/alpha/README.md')).toBe(
      'projects/alpha',
    )
    expect(getParentFolderPath('/archive/2025/alpha/README.md')).toBe(
      'archive/2025/alpha',
    )
  })
})

describe('getMentionableFullPath', () => {
  it('returns vault paths for file, current-file, block, and folder mentionables', () => {
    expect(
      getMentionableFullPath({
        type: 'file',
        file: makeFile('projects/alpha/README.md'),
      }),
    ).toBe('projects/alpha/README.md')
    expect(
      getMentionableFullPath({
        type: 'current-file',
        file: makeFile('notes/roadmap.md'),
      }),
    ).toBe('notes/roadmap.md')
    expect(
      getMentionableFullPath({
        type: 'current-file',
        file: null,
      }),
    ).toBeUndefined()
    expect(
      getMentionableFullPath({
        type: 'block',
        file: makeFile('projects/beta/README.md'),
        content: 'excerpt',
        startLine: 1,
        endLine: 5,
      }),
    ).toBe('projects/beta/README.md')
    expect(
      getMentionableFullPath({
        type: 'heading',
        file: makeFile('projects/beta/README.md'),
        heading: 'Setup',
        level: 2,
        startLine: 8,
      }),
    ).toBe('projects/beta/README.md#Setup')
    expect(
      getMentionableFullPath({
        type: 'folder',
        folder: makeFolder('projects/alpha'),
      }),
    ).toBe('projects/alpha')
  })

  it('returns undefined for non-vault mentionables', () => {
    expect(getMentionableFullPath({ type: 'vault' })).toBeUndefined()
    expect(
      getMentionableFullPath({ type: 'url', url: 'https://example.com' }),
    ).toBeUndefined()
    expect(
      getMentionableFullPath({
        type: 'image',
        name: 'chart.png',
        mimeType: 'image/png',
        data: 'abc',
      }),
    ).toBeUndefined()
  })
})

describe('getMentionableDisambiguators', () => {
  it('omits disambiguators when all filenames are unique', () => {
    const mentionables: Mentionable[] = [
      { type: 'file', file: makeFile('projects/alpha/README.md') },
      { type: 'file', file: makeFile('notes/roadmap.md') },
      { type: 'folder', folder: makeFolder('projects/alpha') },
      { type: 'vault' },
    ]

    expect(getMentionableDisambiguators(mentionables).size).toBe(0)
  })

  it('disambiguates sibling folder collisions while leaving unique files bare', () => {
    const alpha: Mentionable = {
      type: 'file',
      file: makeFile('projects/alpha/README.md'),
    }
    const beta: Mentionable = {
      type: 'file',
      file: makeFile('projects/beta/README.md'),
    }
    const roadmap: Mentionable = {
      type: 'file',
      file: makeFile('notes/roadmap.md'),
    }

    const result = getMentionableDisambiguators([alpha, beta, roadmap])

    expect(result.get(keyOf(alpha))).toBe('alpha/')
    expect(result.get(keyOf(beta))).toBe('beta/')
    expect(result.has(keyOf(roadmap))).toBe(false)
  })

  it('omits empty folder prefix for root files when colliding with nested files', () => {
    const rootReadme: Mentionable = {
      type: 'file',
      file: makeFile('README.md'),
    }
    const nestedReadme: Mentionable = {
      type: 'file',
      file: makeFile('projects/alpha/README.md'),
    }

    const result = getMentionableDisambiguators([rootReadme, nestedReadme])

    expect(result.has(keyOf(rootReadme))).toBe(false)
    expect(result.get(keyOf(nestedReadme))).toBe('alpha/')
  })

  it('expands parent segments for deeply nested collisions sharing a leaf folder', () => {
    const projectsAlpha: Mentionable = {
      type: 'file',
      file: makeFile('projects/alpha/README.md'),
    }
    const archiveAlpha: Mentionable = {
      type: 'file',
      file: makeFile('archive/2025/alpha/README.md'),
    }
    const projectsBeta: Mentionable = {
      type: 'file',
      file: makeFile('projects/beta/README.md'),
    }

    const result = getMentionableDisambiguators([
      projectsAlpha,
      archiveAlpha,
      projectsBeta,
    ])

    expect(result.get(keyOf(projectsAlpha))).toBe('projects/alpha/')
    expect(result.get(keyOf(archiveAlpha))).toBe('2025/alpha/')
    expect(result.get(keyOf(projectsBeta))).toBe('beta/')
  })

  it('handles suffix-contained parent paths without losing uniqueness', () => {
    const shallowAlpha: Mentionable = {
      type: 'file',
      file: makeFile('alpha/README.md'),
    }
    const deepAlpha: Mentionable = {
      type: 'file',
      file: makeFile('archive/alpha/README.md'),
    }

    const result = getMentionableDisambiguators([shallowAlpha, deepAlpha])

    expect(result.get(keyOf(shallowAlpha))).toBe('alpha/')
    expect(result.get(keyOf(deepAlpha))).toBe('archive/alpha/')
  })

  it('handles mixed file, block, and current-file mentionables', () => {
    const alphaFile: Mentionable = {
      type: 'file',
      file: makeFile('projects/alpha/README.md'),
    }
    const alphaBlock: Mentionable = {
      type: 'block',
      file: makeFile('projects/alpha/README.md'),
      content: 'line block',
      startLine: 1,
      endLine: 10,
    }
    const betaBlock: Mentionable = {
      type: 'block',
      file: makeFile('projects/beta/README.md'),
      content: 'other block',
      startLine: 5,
      endLine: 15,
    }
    const currentFileAlpha: Mentionable = {
      type: 'current-file',
      file: makeFile('projects/alpha/README.md'),
    }

    // Same vault path across file, block, and current-file should NOT collide
    expect(
      getMentionableDisambiguators([alphaFile, alphaBlock, currentFileAlpha])
        .size,
    ).toBe(0)

    // Different vault paths across file, block, and current-file SHOULD disambiguate
    const mixedResult = getMentionableDisambiguators([
      alphaFile,
      alphaBlock,
      betaBlock,
      currentFileAlpha,
    ])
    expect(mixedResult.get(keyOf(alphaFile))).toBe('alpha/')
    expect(mixedResult.get(keyOf(alphaBlock))).toBe('alpha/')
    expect(mixedResult.get(keyOf(betaBlock))).toBe('beta/')
    expect(mixedResult.get(keyOf(currentFileAlpha))).toBe('alpha/')
  })

  it('disambiguates colliding folder mentionables', () => {
    const alphaDocs: Mentionable = {
      type: 'folder',
      folder: makeFolder('projects/alpha/docs'),
    }
    const betaDocs: Mentionable = {
      type: 'folder',
      folder: makeFolder('projects/beta/docs'),
    }

    const result = getMentionableDisambiguators([alphaDocs, betaDocs])

    expect(result.get(keyOf(alphaDocs))).toBe('alpha/')
    expect(result.get(keyOf(betaDocs))).toBe('beta/')
  })

  it('disambiguates colliding heading mentionables across folders', () => {
    const alphaHeading: Mentionable = {
      type: 'heading',
      file: makeFile('projects/alpha/README.md'),
      heading: 'Setup',
      level: 2,
      startLine: 3,
    }
    const betaHeading: Mentionable = {
      type: 'heading',
      file: makeFile('projects/beta/README.md'),
      heading: 'Setup',
      level: 2,
      startLine: 3,
    }

    const result = getMentionableDisambiguators([alphaHeading, betaHeading])

    expect(result.get(keyOf(alphaHeading))).toBe('alpha/')
    expect(result.get(keyOf(betaHeading))).toBe('beta/')
  })
})
