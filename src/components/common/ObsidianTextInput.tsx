import { Setting, TextComponent } from 'obsidian'
import { forwardRef, useEffect, useImperativeHandle } from 'react'

import { useObsidianTextControl } from './useObsidianTextControl'

export type ObsidianTextInputHandle = {
  flush: () => void
  getValue: () => string
}

type ObsidianTextInputProps = {
  value: string
  placeholder?: string
  onChange: (value: string) => void
  type?: 'text' | 'number' | 'password'
  debounceMs?: number
}

const createTextInSetting = (setting: Setting): TextComponent | null => {
  let component: TextComponent | null = null
  setting.addText((text) => {
    component = text
  })
  return component
}

const createTextInContainer = (container: HTMLElement): TextComponent =>
  new TextComponent(container)

export const ObsidianTextInput = forwardRef<
  ObsidianTextInputHandle,
  ObsidianTextInputProps
>(function ObsidianTextInput(
  { value, placeholder, onChange, type, debounceMs = 0 },
  ref,
) {
  const { containerRef, component, flushPending, getValue } =
    useObsidianTextControl({
      value,
      placeholder,
      onChange,
      debounceMs,
      createInSetting: createTextInSetting,
      createInContainer: createTextInContainer,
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

  useEffect(() => {
    if (!component || !type) return
    component.inputEl.type = type
  }, [component, type])

  return <div ref={containerRef} />
})
