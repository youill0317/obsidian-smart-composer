import { TFile } from 'obsidian'

import { isCanvasFile, parseCanvasToMarkdown } from './canvas'

describe('isCanvasFile', () => {
  it('detects canvas files by extension or path', () => {
    expect(
      isCanvasFile({
        extension: 'canvas',
        path: 'boards/roadmap.canvas',
      } as TFile),
    ).toBe(true)
    expect(
      isCanvasFile({
        extension: 'CANVAS',
        path: 'boards/roadmap.CANVAS',
      } as TFile),
    ).toBe(true)
    expect(isCanvasFile({ path: 'boards/roadmap.canvas' } as TFile)).toBe(true)
    expect(
      isCanvasFile({ extension: 'md', path: 'notes/plan.md' } as TFile),
    ).toBe(false)
    expect(isCanvasFile(null)).toBe(false)
  })
})

describe('parseCanvasToMarkdown', () => {
  it('formats groups, text, file, link nodes, and edges into clean Markdown without raw coordinates', () => {
    const rawCanvas = JSON.stringify({
      nodes: [
        {
          id: 'g1',
          type: 'group',
          x: -120,
          y: 45,
          width: 800,
          height: 600,
          label: 'Architecture',
        },
        {
          id: 'n1',
          type: 'text',
          x: 10,
          y: 20,
          width: 300,
          height: 150,
          text: '# API Gateway\nHandles auth and routing',
        },
        {
          id: 'n2',
          type: 'file',
          x: 400,
          y: 20,
          width: 250,
          height: 120,
          file: 'specs/auth.md',
          subpath: '#OAuth Flow',
        },
        {
          id: 'n3',
          type: 'link',
          x: 400,
          y: 200,
          width: 250,
          height: 100,
          url: 'https://jsoncanvas.org/spec/1.0/',
        },
      ],
      edges: [
        {
          id: 'e1',
          fromNode: 'n1',
          toNode: 'n2',
          fromSide: 'right',
          toSide: 'left',
          label: 'validates tokens via',
        },
        {
          id: 'e2',
          fromNode: 'n2',
          toNode: 'n3',
        },
      ],
    })

    const markdown = parseCanvasToMarkdown(rawCanvas, {
      filePath: 'boards/system.canvas',
    })

    expect(markdown).toContain('## Groups')
    expect(markdown).toContain('- Architecture')
    expect(markdown).toContain('## Cards')
    expect(markdown).toContain(
      '- **Text**:\n  # API Gateway\n  Handles auth and routing',
    )
    expect(markdown).toContain('- **File**: [[specs/auth.md#OAuth Flow]]')
    expect(markdown).toContain('- **Link**: https://jsoncanvas.org/spec/1.0/')
    expect(markdown).toContain('## Connections')
    expect(markdown).toContain(
      '- API Gateway -> specs/auth.md#OAuth Flow (validates tokens via)',
    )
    expect(markdown).toContain(
      '- specs/auth.md#OAuth Flow -> https://jsoncanvas.org/spec/1.0/',
    )

    // Ensure raw layout coordinates are not emitted
    expect(markdown).not.toContain('-120')
    expect(markdown).not.toContain('width')
    expect(markdown).not.toContain('height')
    expect(markdown).not.toContain('fromSide')
  })

  it('handles malformed JSON safely with a clear fallback notice', () => {
    const result = parseCanvasToMarkdown('{ not valid json', {
      filePath: 'boards/broken.canvas',
    })

    expect(result).toContain('Unable to parse Canvas file')
    expect(result).toContain('boards/broken.canvas')
    expect(result).toContain('invalid JSON')
  })

  it('handles empty or non-object canvas JSON safely', () => {
    expect(parseCanvasToMarkdown('')).toContain('Unable to parse Canvas file')
    expect(parseCanvasToMarkdown('[]')).toContain('expected a JSON object')
    expect(
      parseCanvasToMarkdown(JSON.stringify({ nodes: [], edges: [] })),
    ).toBe('[Empty Canvas]')
  })

  it('bounds oversized canvas output to maxLength with a truncation notice', () => {
    const nodes = Array.from({ length: 50 }, (_, i) => ({
      id: `n${i}`,
      type: 'text',
      text: `Card ${i}: ${'A'.repeat(100)}`,
    }))

    const result = parseCanvasToMarkdown(JSON.stringify({ nodes, edges: [] }), {
      maxLength: 300,
    })

    expect(result.length).toBeLessThanOrEqual(300)
    expect(result).toContain('[Canvas content truncated due to size limit]')
  })
})
