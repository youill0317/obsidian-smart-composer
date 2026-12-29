import { App, Component, Keymap, MarkdownRenderer } from 'obsidian'

import { CHAT_VIEW_TYPE } from '../../constants'

import { ObsidianCodeBlock, renderMarkdownContent } from './ObsidianMarkdown'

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
      querySelectorAll: jest.fn((): unknown[] => []),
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

  it('enables hover-link previews by default using CHAT_VIEW_TYPE and chatView as hoverParent', async () => {
    const trigger = jest.fn()
    const openLinkText = jest.fn()
    const app = {
      workspace: {
        getActiveFile: () => ({ path: 'notes/active.md' }),
        trigger,
        openLinkText,
      },
    } as unknown as App
    const chatView = { hoverPopover: null } as unknown as Component

    const listeners: Record<string, ((event: MouseEvent) => void)[]> = {}
    const linkEl = {
      getAttribute: (name: string) =>
        name === 'href' ? 'notes/target.md' : null,
      addEventListener: jest.fn(
        (type: string, listener: (event: MouseEvent) => void) => {
          ;(listeners[type] ||= []).push(listener)
        },
      ),
    }

    const container = createFakeContainer()
    container.querySelectorAll.mockReturnValue([linkEl])
    renderSpy.mockResolvedValueOnce(undefined)

    await renderMarkdownContent({
      app,
      chatView,
      content: '[[notes/target.md]]',
      containerEl: container as unknown as HTMLElement,
      isCancelled: () => false,
    })

    expect(listeners.mouseover).toHaveLength(1)
    const preventDefault = jest.fn()
    const hoverEvent = {
      preventDefault,
      currentTarget: linkEl,
    } as unknown as MouseEvent

    listeners.mouseover[0](hoverEvent)

    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(trigger).toHaveBeenCalledWith('hover-link', {
      event: hoverEvent,
      source: CHAT_VIEW_TYPE,
      hoverParent: chatView,
      targetEl: linkEl,
      linktext: 'notes/target.md',
      sourcePath: 'notes/active.md',
    })

    const isModEventSpy = jest
      .spyOn(Keymap, 'isModEvent')
      .mockReturnValueOnce('split')
    const clickPreventDefault = jest.fn()
    const clickEvent = {
      preventDefault: clickPreventDefault,
    } as unknown as MouseEvent

    listeners.click[0](clickEvent)

    expect(clickPreventDefault).toHaveBeenCalledTimes(1)
    expect(openLinkText).toHaveBeenCalledWith(
      'notes/target.md',
      'notes/active.md',
      'split',
    )
    isModEventSpy.mockRestore()
  })

  it('forwards explicit sourcePath to MarkdownRenderer.render, openLinkText, and hover-link events', async () => {
    const trigger = jest.fn()
    const openLinkText = jest.fn()
    const app = {
      workspace: {
        getActiveFile: () => ({ path: 'notes/active.md' }),
        trigger,
        openLinkText,
      },
    } as unknown as App
    const chatView = { hoverPopover: null } as unknown as Component

    const listeners: Record<string, ((event: MouseEvent) => void)[]> = {}
    const linkEl = {
      getAttribute: (name: string) =>
        name === 'href' ? './relative-note.md' : null,
      addEventListener: jest.fn(
        (type: string, listener: (event: MouseEvent) => void) => {
          ;(listeners[type] ||= []).push(listener)
        },
      ),
    }

    const container = createFakeContainer()
    container.querySelectorAll.mockReturnValue([linkEl])
    renderSpy.mockResolvedValueOnce(undefined)

    await renderMarkdownContent({
      app,
      chatView,
      content: '[[./relative-note.md]]',
      containerEl: container as unknown as HTMLElement,
      isCancelled: () => false,
      sourcePath: 'projects/source.md',
    })

    expect(renderSpy).toHaveBeenCalledWith(
      app,
      '[[./relative-note.md]]',
      expect.anything(),
      'projects/source.md',
      chatView,
    )

    const hoverEvent = {
      preventDefault: jest.fn(),
      currentTarget: linkEl,
    } as unknown as MouseEvent
    listeners.mouseover[0](hoverEvent)

    expect(trigger).toHaveBeenCalledWith('hover-link', {
      event: hoverEvent,
      source: CHAT_VIEW_TYPE,
      hoverParent: chatView,
      targetEl: linkEl,
      linktext: './relative-note.md',
      sourcePath: 'projects/source.md',
    })

    const isModEventSpy = jest
      .spyOn(Keymap, 'isModEvent')
      .mockReturnValueOnce(false)
    const clickEvent = {
      preventDefault: jest.fn(),
    } as unknown as MouseEvent
    listeners.click[0](clickEvent)

    expect(openLinkText).toHaveBeenCalledWith(
      './relative-note.md',
      'projects/source.md',
      false,
    )
    isModEventSpy.mockRestore()
  })

  it('falls back to the active file path when sourcePath is omitted or empty, and empty string when no active file exists', async () => {
    const trigger = jest.fn()
    const openLinkText = jest.fn()
    const getActiveFile = jest.fn(() => ({ path: 'notes/active.md' }))
    const app = {
      workspace: {
        getActiveFile,
        trigger,
        openLinkText,
      },
    } as unknown as App
    const chatView = { hoverPopover: null } as unknown as Component

    const createLinkedContainer = () => {
      const listeners: Record<string, ((event: MouseEvent) => void)[]> = {}
      const linkEl = {
        getAttribute: (name: string) =>
          name === 'href' ? 'target-note' : null,
        addEventListener: jest.fn(
          (type: string, listener: (event: MouseEvent) => void) => {
            ;(listeners[type] ||= []).push(listener)
          },
        ),
      }
      const container = createFakeContainer()
      container.querySelectorAll.mockReturnValue([linkEl])
      return { container, listeners, linkEl }
    }

    const isModEventSpy = jest
      .spyOn(Keymap, 'isModEvent')
      .mockReturnValue(false)

    // Empty sourcePath falls back to active file
    const emptyCase = createLinkedContainer()
    renderSpy.mockResolvedValueOnce(undefined)
    await renderMarkdownContent({
      app,
      chatView,
      content: '[[target-note]]',
      containerEl: emptyCase.container as unknown as HTMLElement,
      isCancelled: () => false,
      sourcePath: '',
    })

    expect(renderSpy).toHaveBeenLastCalledWith(
      app,
      '[[target-note]]',
      expect.anything(),
      'notes/active.md',
      chatView,
    )
    emptyCase.listeners.click[0]({
      preventDefault: jest.fn(),
    } as unknown as MouseEvent)
    expect(openLinkText).toHaveBeenLastCalledWith(
      'target-note',
      'notes/active.md',
      false,
    )

    // No active file and omitted sourcePath falls back to ''
    getActiveFile.mockReturnValueOnce(null as unknown as { path: string })
    const noActiveCase = createLinkedContainer()
    renderSpy.mockResolvedValueOnce(undefined)
    await renderMarkdownContent({
      app,
      chatView,
      content: '[[target-note]]',
      containerEl: noActiveCase.container as unknown as HTMLElement,
      isCancelled: () => false,
    })

    expect(renderSpy).toHaveBeenLastCalledWith(
      app,
      '[[target-note]]',
      expect.anything(),
      '',
      chatView,
    )
    noActiveCase.listeners.mouseover[0]({
      preventDefault: jest.fn(),
      currentTarget: noActiveCase.linkEl,
    } as unknown as MouseEvent)
    expect(trigger).toHaveBeenLastCalledWith(
      'hover-link',
      expect.objectContaining({
        linktext: 'target-note',
        sourcePath: '',
      }),
    )

    isModEventSpy.mockRestore()
  })
})
