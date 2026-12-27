import { TextAreaComponent } from 'obsidian'
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react'

import { useObsidianSetting } from './ObsidianSetting'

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

export const ObsidianTextArea = forwardRef<
  ObsidianTextAreaHandle,
  ObsidianTextAreaProps
>(function ObsidianTextArea(
  { value, placeholder, onChange, debounceMs = 0 },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null)
  const { setting } = useObsidianSetting()
  const [textAreaComponent, setTextAreaComponent] =
    useState<TextAreaComponent | null>(null)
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

  useImperativeHandle(
    ref,
    () => ({
      flush: () => {
        flushPending()
      },
      getValue: () =>
        textAreaComponent
          ? textAreaComponent.getValue()
          : (pendingValueRef.current ?? valueRef.current),
    }),
    [flushPending, textAreaComponent],
  )

  useEffect(() => {
    if (setting) {
      let newTextAreaComponent: TextAreaComponent | null = null
      setting.addTextArea((component) => {
        newTextAreaComponent = component
      })
      setTextAreaComponent(newTextAreaComponent)

      return () => {
        newTextAreaComponent?.inputEl.remove()
      }
    } else if (containerRef.current) {
      const newTextAreaComponent = new TextAreaComponent(containerRef.current)
      setTextAreaComponent(newTextAreaComponent)

      return () => {
        newTextAreaComponent?.inputEl.remove()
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
    if (!textAreaComponent) return
    textAreaComponent.onChange((v) => {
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
  }, [textAreaComponent])

  useEffect(() => {
    if (!textAreaComponent) return
    if (placeholder) textAreaComponent.setPlaceholder(placeholder)
  }, [textAreaComponent, placeholder])

  useEffect(() => {
    valueRef.current = value
    if (!textAreaComponent) return
    const input = textAreaComponent.inputEl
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
    textAreaComponent.setValue(value)
  }, [textAreaComponent, value])

  useEffect(() => {
    if (!textAreaComponent) return
    const input = textAreaComponent.inputEl
    const handleBlur = () => {
      const flushed = flushPending()
      if (!skippedValueRef.current) return
      skippedValueRef.current = false
      if (!flushed) {
        textAreaComponent.setValue(valueRef.current)
      }
    }
    input.addEventListener('blur', handleBlur)
    return () => input.removeEventListener('blur', handleBlur)
  }, [textAreaComponent, flushPending])

  return <div ref={containerRef} />
})
