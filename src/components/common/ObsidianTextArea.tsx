import { Setting, TextAreaComponent } from 'obsidian'
import { forwardRef, useImperativeHandle } from 'react'

import { useObsidianTextControl } from './useObsidianTextControl'

export type ObsidianTextAreaHandle = {
  flush: () => void
  getValue: () => string
}

type ObsidianTextAreaProps = {
  value: string
  placeholder?: string
  onChange: (value: string) => void
  debounceMs?: number
}

const createTextAreaInSetting = (
  setting: Setting,
): TextAreaComponent | null => {
  let component: TextAreaComponent | null = null
  setting.addTextArea((textArea) => {
    component = textArea
  })
  return component
}

const createTextAreaInContainer = (container: HTMLElement): TextAreaComponent =>
  new TextAreaComponent(container)

export const ObsidianTextArea = forwardRef<
  ObsidianTextAreaHandle,
  ObsidianTextAreaProps
>(function ObsidianTextArea(
  { value, placeholder, onChange, debounceMs = 0 },
  ref,
) {
  const { containerRef, flushPending, getValue } = useObsidianTextControl({
    value,
    placeholder,
    onChange,
    debounceMs,
    createInSetting: createTextAreaInSetting,
    createInContainer: createTextAreaInContainer,
  })

  useImperativeHandle(
    ref,
    () => ({
      flush: () => {
        flushPending()
      },
      getValue,
    }),
    [flushPending, getValue],
  )

  return <div ref={containerRef} />
})
