import { TextComponent } from 'obsidian'
import { useCallback, useEffect, useRef, useState } from 'react'

import { useObsidianSetting } from './ObsidianSetting'

type ObsidianTextInputProps = {
  value: string
  placeholder?: string
  onChange: (value: string) => void
  type?: 'text' | 'number' | 'password'
  debounceMs?: number
}

export function ObsidianTextInput({
  value,
  placeholder,
  onChange,
  type,
  debounceMs = 0,
}: ObsidianTextInputProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const { setting } = useObsidianSetting()
  const [textComponent, setTextComponent] = useState<TextComponent | null>(null)
  const onChangeRef = useRef(onChange)
  const debounceMsRef = useRef(debounceMs)
  const valueRef = useRef(value)
  // Set when a value change arrived while the user was typing.
  const skippedValueRef = useRef(false)
  const pendingValueRef = useRef<string | null>(null)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flushPending = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    if (pendingValueRef.current !== null) {
      const pending = pendingValueRef.current
      pendingValueRef.current = null
      onChangeRef.current(pending)
      return true
    }
    return false
  }, [])

  useEffect(() => {
    if (setting) {
      let newTextComponent: TextComponent | null = null
      setting.addText((component) => {
        newTextComponent = component
      })
      setTextComponent(newTextComponent)

      return () => {
        newTextComponent?.inputEl.remove()
      }
    } else if (containerRef.current) {
      const newTextComponent = new TextComponent(containerRef.current)
      setTextComponent(newTextComponent)

      return () => {
        newTextComponent?.inputEl.remove()
      }
    }
  }, [setting])

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    debounceMsRef.current = debounceMs
    if (debounceMs <= 0) {
      flushPending()
    }
  }, [debounceMs, flushPending])

  useEffect(() => {
    return () => {
      flushPending()
    }
  }, [flushPending])

  useEffect(() => {
    if (!textComponent) return
    textComponent.onChange((v) => {
      const delay = debounceMsRef.current
      if (delay > 0) {
        pendingValueRef.current = v
        if (debounceTimerRef.current !== null) {
          clearTimeout(debounceTimerRef.current)
        }
        debounceTimerRef.current = setTimeout(() => {
          debounceTimerRef.current = null
          if (pendingValueRef.current !== null) {
            const pending = pendingValueRef.current
            pendingValueRef.current = null
            onChangeRef.current(pending)
          }
        }, delay)
      } else {
        onChangeRef.current(v)
      }
    })
  }, [textComponent])

  useEffect(() => {
    if (!textComponent) return
    if (placeholder) textComponent.setPlaceholder(placeholder)
    if (type) textComponent.inputEl.type = type
  }, [textComponent, placeholder, type])

  useEffect(() => {
    valueRef.current = value
    if (!textComponent) return
    const input = textComponent.inputEl
    // A save that finishes while the user is still typing would replace newer
    // keystrokes, so the latest value is applied when the field loses focus.
    if (
      input.ownerDocument.activeElement === input ||
      pendingValueRef.current !== null
    ) {
      skippedValueRef.current = true
      return
    }
    skippedValueRef.current = false
    textComponent.setValue(value)
  }, [textComponent, value])

  useEffect(() => {
    if (!textComponent) return
    const input = textComponent.inputEl
    const handleBlur = () => {
      const flushed = flushPending()
      if (!skippedValueRef.current) return
      skippedValueRef.current = false
      if (!flushed) {
        textComponent.setValue(valueRef.current)
      }
    }
    input.addEventListener('blur', handleBlur)
    return () => input.removeEventListener('blur', handleBlur)
  }, [textComponent, flushPending])

  return <div ref={containerRef} />
}
