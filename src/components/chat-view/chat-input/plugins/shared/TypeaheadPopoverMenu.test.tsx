import React, { ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { renderToStaticMarkup } from 'react-dom/server'

import { MenuOption } from './LexicalMenu'
import { TypeaheadPopoverMenu } from './TypeaheadPopoverMenu'

jest.mock('react-dom', () => ({
  createPortal: jest.fn((children: React.ReactNode) => children),
}))

class TestOption extends MenuOption {
  label: string

  constructor(key: string, label: string) {
    super(key)
    this.label = label
  }
}

type ListItemElement = ReactElement<{
  id: string
  role: string
  tabIndex: number
  className: string
  'aria-selected': boolean
  onMouseEnter: () => void
  onClick: () => void
  children: React.ReactNode
}> & {
  ref: (el: HTMLElement | null) => void
}

type PopoverElement = ReactElement<{
  className: string
  style: React.CSSProperties
  children: ReactElement<{
    children: ListItemElement[]
  }>
}>

describe('TypeaheadPopoverMenu', () => {
  const mockCreatePortal = createPortal as jest.Mock
  const anchorElement = {} as HTMLElement

  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('returns null without creating a portal when anchorElement is null', () => {
    const result = TypeaheadPopoverMenu({
      anchorElement: null,
      options: [new TestOption('a', 'Alpha')],
      selectedIndex: 0,
      selectOptionAndCleanUp: jest.fn(),
      setHighlightedIndex: jest.fn(),
      renderOptionContent: (option) => <span>{option.label}</span>,
    })

    expect(result).toBeNull()
    expect(mockCreatePortal).not.toHaveBeenCalled()
  })

  it('returns null without creating a portal when options is empty', () => {
    const result = TypeaheadPopoverMenu<TestOption>({
      anchorElement,
      options: [],
      selectedIndex: null,
      selectOptionAndCleanUp: jest.fn(),
      setHighlightedIndex: jest.fn(),
      renderOptionContent: (option) => <span>{option.label}</span>,
    })

    expect(result).toBeNull()
    expect(mockCreatePortal).not.toHaveBeenCalled()
  })

  it('portals into anchorElement with assembled popover className and fixed positioning', () => {
    const options = [new TestOption('a', 'Alpha')]

    const defaultPopover = TypeaheadPopoverMenu({
      anchorElement,
      options,
      selectedIndex: 0,
      selectOptionAndCleanUp: jest.fn(),
      setHighlightedIndex: jest.fn(),
      renderOptionContent: (option) => <span>{option.label}</span>,
    }) as unknown as PopoverElement

    expect(mockCreatePortal).toHaveBeenCalledTimes(1)
    expect(mockCreatePortal).toHaveBeenCalledWith(
      expect.anything(),
      anchorElement,
    )
    expect(defaultPopover.props.className).toBe('smtcmp-popover')
    expect(defaultPopover.props.style).toEqual({ position: 'fixed' })

    const customPopover = TypeaheadPopoverMenu({
      anchorElement,
      options,
      selectedIndex: 0,
      selectOptionAndCleanUp: jest.fn(),
      setHighlightedIndex: jest.fn(),
      popoverClassName: 'smtcmp-mention-popover',
      renderOptionContent: (option) => <span>{option.label}</span>,
    }) as unknown as PopoverElement

    expect(customPopover.props.className).toBe(
      'smtcmp-popover smtcmp-mention-popover',
    )
  })

  it('renders accessible option shells with selected state, typeahead IDs, and custom content', () => {
    const options = [
      new TestOption('first', 'First option'),
      new TestOption('second', 'Second option'),
    ]

    const html = renderToStaticMarkup(
      <TypeaheadPopoverMenu
        anchorElement={anchorElement}
        options={options}
        selectedIndex={1}
        selectOptionAndCleanUp={jest.fn()}
        setHighlightedIndex={jest.fn()}
        popoverClassName="smtcmp-mention-popover"
        renderOptionContent={(option) => (
          <span className="text">{option.label}</span>
        )}
      />,
    )

    expect(html).toContain(
      '<div class="smtcmp-popover smtcmp-mention-popover" style="position:fixed">',
    )
    expect(html).toContain(
      '<li tabindex="-1" class="item" role="option" aria-selected="false" id="typeahead-item-0"><span class="text">First option</span></li>',
    )
    expect(html).toContain(
      '<li tabindex="-1" class="item selected" role="option" aria-selected="true" id="typeahead-item-1"><span class="text">Second option</span></li>',
    )
  })

  it('applies optional title attributes from getOptionTitle', () => {
    const options = [
      new TestOption('first', 'First option'),
      new TestOption('second', 'Second option'),
    ]

    const html = renderToStaticMarkup(
      <TypeaheadPopoverMenu
        anchorElement={anchorElement}
        options={options}
        selectedIndex={0}
        selectOptionAndCleanUp={jest.fn()}
        setHighlightedIndex={jest.fn()}
        getOptionTitle={(option) =>
          option.key === 'first' ? 'projects/alpha/README.md' : undefined
        }
        renderOptionContent={(option) => (
          <span className="text">{option.label}</span>
        )}
      />,
    )

    expect(html).toContain(
      '<li tabindex="-1" class="item selected" role="option" aria-selected="true" id="typeahead-item-0" title="projects/alpha/README.md"><span class="text">First option</span></li>',
    )
    expect(html).toContain(
      '<li tabindex="-1" class="item" role="option" aria-selected="false" id="typeahead-item-1"><span class="text">Second option</span></li>',
    )
  })

  it('wires option.setRefElement through each option ref callback', () => {
    const option = new TestOption('a', 'Alpha')
    const setRefSpy = jest.spyOn(option, 'setRefElement')
    const mockLiElement = {} as HTMLElement

    const popover = TypeaheadPopoverMenu({
      anchorElement,
      options: [option],
      selectedIndex: 0,
      selectOptionAndCleanUp: jest.fn(),
      setHighlightedIndex: jest.fn(),
      renderOptionContent: (item) => <span>{item.label}</span>,
    }) as unknown as PopoverElement

    const [listItem] = popover.props.children.props.children
    listItem.ref(mockLiElement)

    expect(setRefSpy).toHaveBeenCalledWith(mockLiElement)
    expect(option.ref?.current).toBe(mockLiElement)

    listItem.ref(null)
    expect(setRefSpy).toHaveBeenCalledWith(null)
    expect(option.ref?.current).toBeNull()
  })

  it('invokes setHighlightedIndex on hover and calls setHighlightedIndex before selectOptionAndCleanUp on click', () => {
    const options = [
      new TestOption('first', 'First'),
      new TestOption('second', 'Second'),
    ]
    const callOrder: string[] = []
    const setHighlightedIndex = jest.fn((index: number) => {
      callOrder.push(`highlight:${index}`)
    })
    const selectOptionAndCleanUp = jest.fn((option: TestOption) => {
      callOrder.push(`select:${option.key}`)
    })

    const popover = TypeaheadPopoverMenu({
      anchorElement,
      options,
      selectedIndex: 0,
      selectOptionAndCleanUp,
      setHighlightedIndex,
      renderOptionContent: (option) => <span>{option.label}</span>,
    }) as unknown as PopoverElement

    const [, secondItem] = popover.props.children.props.children

    secondItem.props.onMouseEnter()
    expect(setHighlightedIndex).toHaveBeenCalledWith(1)
    expect(selectOptionAndCleanUp).not.toHaveBeenCalled()

    callOrder.length = 0
    setHighlightedIndex.mockClear()

    secondItem.props.onClick()
    expect(setHighlightedIndex).toHaveBeenCalledWith(1)
    expect(selectOptionAndCleanUp).toHaveBeenCalledWith(options[1])
    expect(callOrder).toEqual(['highlight:1', 'select:second'])
  })
})
