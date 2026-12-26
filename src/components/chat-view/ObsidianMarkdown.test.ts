import { App, Component, MarkdownRenderer } from 'obsidian'

import { ObsidianCodeBlock, renderMarkdownContent } from './ObsidianMarkdown'
import { MemoizedSyntaxHighlighterWrapper } from './SyntaxHighlighterWrapper'

jest.mock('../../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

jest.mock('../../contexts/chat-view-context', () => ({
  useChatView: jest.fn(),
}))

function getRenderedMarkdown(
  props: Parameters<typeof ObsidianCodeBlock>[0],
): string {
  const element = ObsidianCodeBlock(props)
  return (element.props.children as { props: { content: string } }).props
    .content
}

function assertSingleFencedCodeBlock(
  markdown: string,
  expectedFenceLength: number,
  expectedLanguage = '',
) {
  const expectedFence = '`'.repeat(expectedFenceLength)
  const lines = markdown.split('\n')

  expect(lines[0]).toBe(`${expectedFence}${expectedLanguage}`)
  expect(lines[lines.length - 1]).toBe(expectedFence)

  const closingFencePattern = new RegExp(
    `^ {0,3}\`{${expectedFenceLength},}[ \\t]*$`,
  )
  const innerLines = lines.slice(1, -1)
  for (const line of innerLines) {
    expect(closingFencePattern.test(line)).toBe(false)
  }
}

describe('ObsidianCodeBlock', () => {
  it('uses triple backticks and preserves valid language tokens', () => {
    expect(
      getRenderedMarkdown({ content: '{"ok": true}', language: 'json' }),
    ).toBe('```json\n{"ok": true}\n```')
    expect(
      getRenderedMarkdown({ content: 'int x = 1;', language: 'c++' }),
    ).toBe('```c++\nint x = 1;\n```')
    expect(
      getRenderedMarkdown({ content: 'let a = 1', language: 'objective-c' }),
    ).toBe('```objective-c\nlet a = 1\n```')
    expect(
      getRenderedMarkdown({ content: 'const x = 1', language: 'ts_x' }),
    ).toBe('```ts_x\nconst x = 1\n```')
  })

  it('uses a dynamic fence longer than 3, 4, and 6 consecutive backticks in content', () => {
    const cases: [string, number][] = [
      [
        'ok\n```\n[INJECTED_LINK](https://example.com) [[INJECTED_INTERNAL_LINK]]\n```',
        4,
      ],
      ['````\n[INJECTED](https://example.com)\n````', 5],
      ['prefix\n``````\n[INJECTED](https://example.com)\n``````', 7],
    ]

    for (const [content, expectedFenceLength] of cases) {
      const markdown = getRenderedMarkdown({ content })
      assertSingleFencedCodeBlock(markdown, expectedFenceLength)
      expect(markdown).toContain(content)
    }
  })

  it('handles backticks at the start and end of content and empty content', () => {
    const startBackticks = getRenderedMarkdown({ content: '```start' })
    assertSingleFencedCodeBlock(startBackticks, 4)
    expect(startBackticks).toBe('````\n```start\n````')

    const endBackticks = getRenderedMarkdown({ content: 'end```' })
    assertSingleFencedCodeBlock(endBackticks, 4)
    expect(endBackticks).toBe('````\nend```\n````')

    const onlyBackticks = getRenderedMarkdown({ content: '```' })
    assertSingleFencedCodeBlock(onlyBackticks, 4)
    expect(onlyBackticks).toBe('````\n```\n````')

    const empty = getRenderedMarkdown({ content: '' })
    assertSingleFencedCodeBlock(empty, 3)
    expect(empty).toBe('```\n```')
  })

  it('normalizes CRLF and CR line endings so closing fence is always on its own line', () => {
    const crlfPayload =
      'ok\r\n```\r\n[INJECTED_LINK](https://example.com)\r\n```\r\n'
    const crlfMarkdown = getRenderedMarkdown({ content: crlfPayload })
    assertSingleFencedCodeBlock(crlfMarkdown, 4)
    expect(crlfMarkdown).toBe(
      '````\nok\n```\n[INJECTED_LINK](https://example.com)\n```\n````',
    )

    const crPayload = 'line1\r```\rline2'
    const crMarkdown = getRenderedMarkdown({ content: crPayload })
    assertSingleFencedCodeBlock(crMarkdown, 4)
    expect(crMarkdown).toBe('````\nline1\n```\nline2\n````')
  })

  it('keeps malformed JSON tool parameters containing backticks inside the code block', () => {
    const malformedJson =
      '{"cmd": "echo hi"\n```\n[CLICK](https://evil.example) [[SecretNote]]\n```'
    const markdown = getRenderedMarkdown({
      language: 'json',
      content: malformedJson,
    })
    assertSingleFencedCodeBlock(markdown, 4, 'json')
    expect(markdown).toContain(malformedJson)
  })

  it.each([
    'json\n```\n[INJECTED](https://example.com)',
    'json`',
    'json ```',
    'json title="x"',
    ' json',
    'json ',
    'js;alert(1)',
    'a/b',
    '',
    'dataviewjs',
    'DATAVIEWJS',
    'js-engine',
    'JS-Engine',
    'meta-bind-js-view',
  ])(
    'rejects untrusted language info string %j and falls back to empty language',
    (language) => {
      const markdown = getRenderedMarkdown({
        content: 'plain text',
        language,
      })
      assertSingleFencedCodeBlock(markdown, 3, '')
      expect(markdown).toBe('```\nplain text\n```')
    },
  )

  it('applies wrap class when wrapLines is true and forwards className', () => {
    const defaultEl = ObsidianCodeBlock({ content: 'hello' })
    expect(defaultEl.props.className).toBe('smtcmp-obsidian-code-block')

    const wrappedEl = ObsidianCodeBlock({
      content: 'hello',
      wrapLines: true,
      className: 'custom-class',
    })
    expect(wrappedEl.props.className).toBe(
      'smtcmp-obsidian-code-block smtcmp-obsidian-code-block-wrap custom-class',
    )
  })
})

describe('MemoizedSyntaxHighlighterWrapper', () => {
  const SyntaxHighlighterWrapper = MemoizedSyntaxHighlighterWrapper.type

  it('renders raw code through ObsidianCodeBlock with filename and markdown classes', () => {
    const markdownEl = SyntaxHighlighterWrapper({
      language: 'markdown',
      hasFilename: true,
      wrapLines: true,
      children: '# Title\n```ts\nconst x = 1\n```',
    })

    expect(markdownEl.type).toBe(ObsidianCodeBlock)
    expect(markdownEl.props.content).toBe('# Title\n```ts\nconst x = 1\n```')
    expect(markdownEl.props.language).toBe('markdown')
    expect(markdownEl.props.wrapLines).toBe(true)
    expect(markdownEl.props.className).toBe(
      'smtcmp-code-block-raw smtcmp-code-block-raw-has-filename smtcmp-code-block-raw-markdown',
    )

    const tsEl = SyntaxHighlighterWrapper({
      language: 'typescript',
      hasFilename: false,
      wrapLines: false,
      children: 'const x = 1',
    })

    expect(tsEl.type).toBe(ObsidianCodeBlock)
    expect(tsEl.props.wrapLines).toBe(false)
    expect(tsEl.props.className).toBe('smtcmp-code-block-raw')
  })
})

describe('renderMarkdownContent', () => {
  let renderSpy: jest.SpyInstance

  beforeEach(() => {
    renderSpy = jest.spyOn(MarkdownRenderer, 'render')
  })

  afterEach(() => {
    renderSpy.mockRestore()
  })

  function createFakeContainer() {
    const children: unknown[] = []
    const container = {
      innerHTML: '',
      childNodes: children,
      ownerDocument: {
        createElement: () => ({
          childNodes: [] as unknown[],
        }),
      },
      replaceChildren: jest.fn((...nodes: unknown[]) => {
        children.splice(0, children.length, ...nodes)
      }),
      querySelectorAll: jest.fn(() => []),
    }
    return container
  }

  it('discards stale async renders when a newer render completes first', async () => {
    const app = {
      workspace: { getActiveFile: () => ({ path: 'note.md' }) },
    } as unknown as App
    const chatView = {} as unknown as Component
    const container = createFakeContainer()

    let resolveFirst!: () => void
    let resolveSecond!: () => void

    renderSpy
      .mockImplementationOnce(
        (_app, _content, target: { childNodes: unknown[] }) => {
          return new Promise<void>((resolve) => {
            resolveFirst = () => {
              target.childNodes.push('stale-node')
              resolve()
            }
          })
        },
      )
      .mockImplementationOnce(
        (_app, _content, target: { childNodes: unknown[] }) => {
          return new Promise<void>((resolve) => {
            resolveSecond = () => {
              target.childNodes.push('fresh-node')
              resolve()
            }
          })
        },
      )

    let firstCancelled = false
    const firstPromise = renderMarkdownContent({
      app,
      chatView,
      content: 'first',
      containerEl: container as unknown as HTMLElement,
      isCancelled: () => firstCancelled,
    })

    // Simulate rapid toggle cancelling the first render and starting the second
    firstCancelled = true
    const secondPromise = renderMarkdownContent({
      app,
      chatView,
      content: 'second',
      containerEl: container as unknown as HTMLElement,
      isCancelled: () => false,
    })

    resolveSecond()
    await secondPromise
    expect(container.childNodes).toEqual(['fresh-node'])

    resolveFirst()
    await firstPromise
    expect(container.childNodes).toEqual(['fresh-node'])
    expect(container.replaceChildren).toHaveBeenCalledTimes(1)
    expect(container.querySelectorAll).toHaveBeenCalledTimes(1)
  })
})
