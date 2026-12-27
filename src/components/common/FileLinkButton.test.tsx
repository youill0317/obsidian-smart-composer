import { App, Keymap } from 'obsidian'
import { ReactElement, MouseEvent as ReactMouseEvent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { CHAT_VIEW_TYPE } from '../../constants'
import { useApp } from '../../contexts/app-context'
import { useOptionalChatView } from '../../contexts/chat-view-context'
import { openMarkdownFile } from '../../utils/obsidian'

import { FileLinkButton } from './FileLinkButton'

jest.mock('../../utils/obsidian', () => ({
  openMarkdownFile: jest.fn(),
}))

jest.mock('../../contexts/app-context', () => ({
  useApp: jest.fn(),
}))

jest.mock('../../contexts/chat-view-context', () => ({
  useOptionalChatView: jest.fn(),
}))

describe('FileLinkButton', () => {
  const trigger = jest.fn()
  const getActiveFile = jest.fn(() => ({ path: 'notes/active.md' }))
  const mockApp = {
    workspace: {
      trigger,
      getActiveFile,
    },
  } as unknown as App

  beforeEach(() => {
    jest.clearAllMocks()
    ;(useApp as jest.Mock).mockReturnValue(mockApp)
    ;(useOptionalChatView as jest.Mock).mockReturnValue(undefined)
    ;(Keymap.isModEvent as jest.Mock).mockReturnValue(false)
  })

  it('renders a native button with shared file-link class and default path title', () => {
    const html = renderToStaticMarkup(
      <FileLinkButton path="notes/example.md" startLine={12}>
        example.md
      </FileLinkButton>,
    )

    expect(html).toContain('<button type="button"')
    expect(html).toContain('class="smtcmp-file-link-button"')
    expect(html).toContain('title="notes/example.md"')
    expect(html).toContain('example.md')
  })

  it('allows callers to override the default title tooltip', () => {
    const html = renderToStaticMarkup(
      <FileLinkButton path="notes/example.md" title="Custom label">
        example.md
      </FileLinkButton>,
    )

    expect(html).toContain('title="Custom label"')
    expect(html).not.toContain('title="notes/example.md"')
  })

  it('invokes openMarkdownFile with path and optional startLine on click', () => {
    const element = FileLinkButton({
      path: 'notes/example.md',
      startLine: 42,
      children: 'example.md',
    }) as ReactElement<{ onClick: () => void }>

    element.props.onClick()

    expect(openMarkdownFile).toHaveBeenCalledWith(
      mockApp,
      'notes/example.md',
      42,
    )
  })

  it('passes Keymap.isModEvent result to openMarkdownFile on modifier click', () => {
    const isModEventSpy = jest
      .spyOn(Keymap, 'isModEvent')
      .mockReturnValueOnce('split')
    const onClick = jest.fn()
    const nativeEvent = { metaKey: true, altKey: true } as MouseEvent
    const clickEvent = {
      nativeEvent,
    } as unknown as ReactMouseEvent<HTMLButtonElement>

    const element = FileLinkButton({
      path: 'notes/example.md',
      startLine: 10,
      onClick,
      children: 'example.md',
    }) as ReactElement<{
      onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void
    }>

    element.props.onClick(clickEvent)

    expect(isModEventSpy).toHaveBeenCalledWith(nativeEvent)
    expect(openMarkdownFile).toHaveBeenCalledWith(
      mockApp,
      'notes/example.md',
      10,
      'split',
    )
    expect(onClick).toHaveBeenCalledWith(clickEvent)
    isModEventSpy.mockRestore()
  })

  it('triggers hover-link with ChatView hoverParent and scroll state on mouse enter', () => {
    const mockChatView = { hoverPopover: null }
    ;(useOptionalChatView as jest.Mock).mockReturnValue(mockChatView)
    const onMouseEnter = jest.fn()
    const nativeEvent = { metaKey: true } as MouseEvent
    const currentTarget = {} as HTMLButtonElement
    const hoverEvent = {
      nativeEvent,
      currentTarget,
    } as unknown as ReactMouseEvent<HTMLButtonElement>

    const element = FileLinkButton({
      path: 'notes/example.md',
      startLine: 15,
      onMouseEnter,
      children: 'example.md',
    }) as ReactElement<{
      onMouseEnter: (event: ReactMouseEvent<HTMLButtonElement>) => void
    }>

    element.props.onMouseEnter(hoverEvent)

    expect(trigger).toHaveBeenCalledWith('hover-link', {
      event: nativeEvent,
      source: CHAT_VIEW_TYPE,
      hoverParent: mockChatView,
      targetEl: currentTarget,
      linktext: 'notes/example.md',
      sourcePath: 'notes/active.md',
      state: { scroll: 14 },
    })
    expect(onMouseEnter).toHaveBeenCalledWith(hoverEvent)
  })

  it('falls back to a default hoverParent when rendered outside ChatViewProvider', () => {
    const nativeEvent = {} as MouseEvent
    const currentTarget = {} as HTMLButtonElement
    const hoverEvent = {
      nativeEvent,
      currentTarget,
    } as unknown as ReactMouseEvent<HTMLButtonElement>

    const element = FileLinkButton({
      path: 'notes/example.md',
      children: 'example.md',
    }) as ReactElement<{
      onMouseEnter: (event: ReactMouseEvent<HTMLButtonElement>) => void
    }>

    element.props.onMouseEnter(hoverEvent)

    expect(trigger).toHaveBeenCalledWith('hover-link', {
      event: nativeEvent,
      source: CHAT_VIEW_TYPE,
      hoverParent: { hoverPopover: null },
      targetEl: currentTarget,
      linktext: 'notes/example.md',
      sourcePath: 'notes/active.md',
    })
  })
})
