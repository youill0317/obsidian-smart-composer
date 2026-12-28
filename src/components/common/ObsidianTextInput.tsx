import { Setting, TextComponent } from 'obsidian'
import { useEffect } from 'react'

import { useObsidianTextControl } from './useObsidianTextControl'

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

export function ObsidianTextInput({
  value,
  placeholder,
  onChange,
  type,
  debounceMs = 0,
}: ObsidianTextInputProps) {
  const { containerRef, component } = useObsidianTextControl({
    value,
    placeholder,
    onChange,
    debounceMs,
    createInSetting: createTextInSetting,
    createInContainer: createTextInContainer,
  })

  useEffect(() => {
    if (!component || !type) return
    component.inputEl.type = type
  }, [component, type])

  return <div ref={containerRef} />
}
