import { TFile, TFolder } from 'obsidian'

import {
  calculateFileDistance,
  calculatePathDistanceFromSegments,
  insertTextIntoFileContent,
} from './obsidian'

it('inserts a voice note at the editor position without changing CRLF line endings', () => {
  const result = insertTextIntoFileContent('One\r\nTwo\r\nThree', {
    offset: 7,
    text: '## Summary\nA note',
  })
  expect(result).toBe('One\r\nTwo\r\n## Summary\r\nA note\r\nThree')
})

describe('calculateFileDistance and calculatePathDistanceFromSegments', () => {
  const asPathItem = (path: string) => ({ path }) as TFile | TFolder

  it('returns null for different top-level folders including prefix collisions', () => {
    expect(
      calculateFileDistance(
        asPathItem('Projects/Alpha/a.md'),
        asPathItem('Archive/Alpha/a.md'),
      ),
    ).toBeNull()
    expect(
      calculateFileDistance(
        asPathItem('Projects/Alpha/a.md'),
        asPathItem('Projects2/Alpha/a.md'),
      ),
    ).toBeNull()
    expect(
      calculateFileDistance(asPathItem('root1.md'), asPathItem('root2.md')),
    ).toBeNull()
  })

  it('calculates exact tree distance for files and folders sharing a top-level folder', () => {
    expect(
      calculateFileDistance(
        asPathItem('Projects/Alpha/a.md'),
        asPathItem('Projects/Alpha/b.md'),
      ),
    ).toBe(2)
    expect(
      calculateFileDistance(
        asPathItem('Projects/Alpha/a.md'),
        asPathItem('Projects/Alpha'),
      ),
    ).toBe(1)
    expect(
      calculateFileDistance(
        asPathItem('Projects/Alpha/specs/a.md'),
        asPathItem('Projects/Beta/b.md'),
      ),
    ).toBe(5)
    expect(
      calculateFileDistance(
        asPathItem('Projects/Alpha/a.md'),
        asPathItem('Projects/Alpha/a.md'),
      ),
    ).toBe(0)
  })

  it('matches calculateFileDistance when using pre-split segments', () => {
    const basePath = 'Projects/Alpha/specs/overview.md'
    const baseSegments = basePath.split('/')
    const targets = [
      'Projects',
      'Projects/Alpha',
      'Projects/Alpha/specs',
      'Projects/Alpha/specs/details.md',
      'Projects/Beta/plan.md',
      'Projects2/Alpha/specs/overview.md',
      'Other/note.md',
      'note.md',
      '',
    ]

    for (const target of targets) {
      expect(calculatePathDistanceFromSegments(baseSegments, target)).toBe(
        calculateFileDistance(asPathItem(basePath), asPathItem(target)),
      )
    }
    expect(calculatePathDistanceFromSegments([], 'Projects/a.md')).toBeNull()
  })
})
