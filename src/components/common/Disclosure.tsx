import { clsx } from 'clsx'
import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react'
import { CSSProperties, ReactNode, useId, useState } from 'react'

export type DisclosureProps = {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  trigger: ReactNode | ((isOpen: boolean) => ReactNode)
  children: ReactNode
  className?: string
  triggerClassName?: string
  panelClassName?: string
  panelStyle?: CSSProperties
  keepMounted?: boolean
  panelHidden?: boolean
  chevron?: 'leading' | 'trailing' | 'none'
  chevronClassName?: string
  chevronSize?: number
}

export function Disclosure({
  open,
  defaultOpen = false,
  onOpenChange,
  trigger,
  children,
  className,
  triggerClassName,
  panelClassName,
  panelStyle,
  keepMounted = false,
  panelHidden,
  chevron = 'none',
  chevronClassName,
  chevronSize = 16,
}: DisclosureProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const panelId = useId()

  const isControlled = open !== undefined
  const isOpen = isControlled ? open : uncontrolledOpen

  const handleToggle = () => {
    const nextOpen = !isOpen
    if (!isControlled) {
      setUncontrolledOpen(nextOpen)
    }
    onOpenChange?.(nextOpen)
  }

  const triggerContent =
    typeof trigger === 'function' ? trigger(isOpen) : trigger

  const leadingChevron =
    chevron === 'leading' ? (
      <span
        className={clsx('smtcmp-disclosure-chevron', chevronClassName)}
        aria-hidden="true"
      >
        {isOpen ? (
          <ChevronDown size={chevronSize} aria-hidden="true" />
        ) : (
          <ChevronRight size={chevronSize} aria-hidden="true" />
        )}
      </span>
    ) : null

  const trailingChevron =
    chevron === 'trailing' ? (
      isOpen ? (
        <ChevronUp className={chevronClassName} aria-hidden="true" />
      ) : (
        <ChevronDown className={chevronClassName} aria-hidden="true" />
      )
    ) : null

  const isPanelHidden = panelHidden ?? !isOpen

  const content = (
    <>
      <button
        type="button"
        className={clsx('smtcmp-disclosure-trigger', triggerClassName)}
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={handleToggle}
      >
        {leadingChevron}
        {triggerContent}
        {trailingChevron}
      </button>
      {keepMounted ? (
        <div
          id={panelId}
          className={panelClassName}
          style={panelStyle}
          hidden={isPanelHidden}
        >
          {children}
        </div>
      ) : (
        isOpen && (
          <div id={panelId} className={panelClassName} style={panelStyle}>
            {children}
          </div>
        )
      )}
    </>
  )

  if (className) {
    return <div className={className}>{content}</div>
  }

  return content
}
