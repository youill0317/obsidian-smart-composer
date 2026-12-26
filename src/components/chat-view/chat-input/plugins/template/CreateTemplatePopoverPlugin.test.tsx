import { App } from 'obsidian'
import * as React from 'react'

import CreateTemplatePopoverPlugin from './CreateTemplatePopoverPlugin'

let capturedSelectionCommandHandler: (() => boolean) | null = null
const mockSetIsPopoverOpen = jest.fn()

jest.mock('@lexical/react/LexicalComposerContext', () => ({
  useLexicalComposerContext: () => [
    {
      registerCommand: jest.fn((_cmd, handler: () => boolean) => {
        capturedSelectionCommandHandler = handler
        return jest.fn()
      }),
      registerTextContentListener: jest.fn(() => jest.fn()),
      update: jest.fn(),
    },
  ],
}))

jest.mock('../../../../modals/TemplateFormModal', () => ({
  CreateTemplateModal: jest.fn().mockImplementation(() => ({
    open: jest.fn(),
  })),
}))

describe('CreateTemplatePopoverPlugin', () => {
  const originalDocument = global.document

  beforeEach(() => {
    jest.clearAllMocks()
    capturedSelectionCommandHandler = null
  })

  afterEach(() => {
    global.document = originalDocument
    jest.restoreAllMocks()
  })

  it('hides popover without throwing when document.getSelection() has zero ranges', () => {
    const getRangeAt = jest.fn(() => {
      throw new DOMException('IndexSizeError', 'IndexSizeError')
    })

    global.document = {
      getSelection: jest.fn(() => ({
        rangeCount: 0,
        getRangeAt,
      })),
    } as unknown as Document

    let stateCallIndex = 0
    jest.spyOn(React, 'useState').mockImplementation((initial?: unknown) => {
      stateCallIndex += 1
      if (stateCallIndex === 2) {
        return [true, mockSetIsPopoverOpen]
      }
      return [initial, jest.fn()]
    })
    jest
      .spyOn(React, 'useCallback')
      .mockImplementation(
        <T extends (...args: never[]) => unknown>(fn: T) => fn,
      )
    jest.spyOn(React, 'useRef').mockReturnValue({ current: null })
    jest.spyOn(React, 'useEffect').mockImplementation((effect) => {
      effect()
    })

    const anchorElement = {
      getBoundingClientRect: jest.fn(),
    } as unknown as HTMLElement
    const contentEditableElement = {
      contains: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    } as unknown as HTMLElement

    CreateTemplatePopoverPlugin({
      app: {} as App,
      anchorElement,
      contentEditableElement,
    })

    expect(capturedSelectionCommandHandler).not.toBeNull()
    expect(() => capturedSelectionCommandHandler?.()).not.toThrow()
    expect(getRangeAt).not.toHaveBeenCalled()
    expect(mockSetIsPopoverOpen).toHaveBeenCalledWith(false)
  })

  it('hides popover without throwing when document.getSelection() returns null', () => {
    global.document = {
      getSelection: jest.fn(() => null),
    } as unknown as Document

    let stateCallIndex = 0
    jest.spyOn(React, 'useState').mockImplementation((initial?: unknown) => {
      stateCallIndex += 1
      if (stateCallIndex === 2) {
        return [true, mockSetIsPopoverOpen]
      }
      return [initial, jest.fn()]
    })
    jest
      .spyOn(React, 'useCallback')
      .mockImplementation(
        <T extends (...args: never[]) => unknown>(fn: T) => fn,
      )
    jest.spyOn(React, 'useRef').mockReturnValue({ current: null })
    jest.spyOn(React, 'useEffect').mockImplementation((effect) => {
      effect()
    })

    const anchorElement = {} as HTMLElement
    const contentEditableElement = {
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    } as unknown as HTMLElement

    CreateTemplatePopoverPlugin({
      app: {} as App,
      anchorElement,
      contentEditableElement,
    })

    expect(() => capturedSelectionCommandHandler?.()).not.toThrow()
    expect(mockSetIsPopoverOpen).toHaveBeenCalledWith(false)
  })
})
