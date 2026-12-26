import { clsx } from 'clsx'
import React from 'react'
import { createPortal } from 'react-dom'

import { MenuOption } from './LexicalMenu'

type TypeaheadPopoverMenuProps<TOption extends MenuOption> = {
  anchorElement: HTMLElement | null
  options: TOption[]
  selectedIndex: number | null
  selectOptionAndCleanUp: (option: TOption) => void
  setHighlightedIndex: (index: number) => void
  renderOptionContent: (option: TOption) => React.ReactNode
  getOptionTitle?: (option: TOption) => string | undefined
  popoverClassName?: string
}

export function TypeaheadPopoverMenu<TOption extends MenuOption>({
  anchorElement,
  options,
  selectedIndex,
  selectOptionAndCleanUp,
  setHighlightedIndex,
  renderOptionContent,
  getOptionTitle,
  popoverClassName,
}: TypeaheadPopoverMenuProps<TOption>): React.ReactPortal | null {
  if (!anchorElement || options.length === 0) {
    return null
  }

  return createPortal(
    <div
      className={clsx('smtcmp-popover', popoverClassName)}
      style={{
        position: 'fixed',
      }}
    >
      <ul>
        {options.map((option, index) => {
          const isSelected = selectedIndex === index
          return (
            <li
              key={option.key}
              tabIndex={-1}
              className={clsx('item', isSelected && 'selected')}
              ref={(el) => option.setRefElement(el)}
              role="option"
              aria-selected={isSelected}
              id={`typeahead-item-${index}`}
              title={getOptionTitle?.(option)}
              onMouseEnter={() => {
                setHighlightedIndex(index)
              }}
              onClick={() => {
                setHighlightedIndex(index)
                selectOptionAndCleanUp(option)
              }}
            >
              {renderOptionContent(option)}
            </li>
          )
        })}
      </ul>
    </div>,
    anchorElement,
  )
}
