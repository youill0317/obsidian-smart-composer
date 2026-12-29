import { AbstractTextComponent, Setting } from 'obsidian'
import { useCallback, useEffect, useRef, useState } from 'react'

import { useObsidianSetting } from './ObsidianSetting'

type UseObsidianTextControlOptions<
  T extends AbstractTextComponent<HTMLInputElement | HTMLTextAreaElement>,
> = {
  value: string
  placeholder?: string
  onChange: (value: string) => void
  debounceMs?: number
  createInSetting: (setting: Setting) => T | null
  createInContainer: (container: HTMLElement) => T
}

export function useObsidianTextControl<
  T extends AbstractTextComponent<HTMLInputElement | HTMLTextAreaElement>,
>({
  value,
  placeholder,
  onChange,
  debounceMs = 0,
  createInSetting,
  createInContainer,
}: UseObsidianTextControlOptions<T>) {
  const containerRef = useRef<HTMLDivElement>(null)
  const { setting } = useObsidianSetting()
  const [component, setComponent] = useState<T | null>(null)
  const onChangeRef = useRef(onChange)
  const debounceMsRef = useRef(debounceMs)
  const valueRef = useRef(value)
  // Set when a value change arrived while the user was typing.
  const skippedValueRef = useRef(false)
  const pendingValueRef = useRef<string | null>(null)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const emitChange = useCallback((nextValue: string) => {
    const result: unknown = onChangeRef.current(nextValue)
    if (
      result !== null &&
      typeof result === 'object' &&
      'then' in result &&
      typeof (result as PromiseLike<unknown>).then === 'function'
    ) {
      void Promise.resolve(result).catch(() => {})
    }
  }, [])

  const flushPending = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    if (pendingValueRef.current !== null) {
      const pending = pendingValueRef.current
      pendingValueRef.current = null
      emitChange(pending)
      return true
    }
    return false
  }, [emitChange])

  const getValue = useCallback(
    () =>
      component
        ? component.getValue()
        : (pendingValueRef.current ?? valueRef.current),
    [component],
  )

  useEffect(() => {
    if (setting) {
      const newComponent = createInSetting(setting)
      setComponent(newComponent)

      return () => {
        newComponent?.inputEl.remove()
      }
    } else if (containerRef.current) {
      const newComponent = createInContainer(containerRef.current)
      setComponent(newComponent)

      return () => {
        newComponent.inputEl.remove()
      }
    }
  }, [setting, createInSetting, createInContainer])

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
    if (!component) return
    component.onChange((v) => {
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
            emitChange(pending)
          }
        }, delay)
      } else {
        emitChange(v)
      }
    })
  }, [component, emitChange])

  useEffect(() => {
    if (!component) return
    if (placeholder) component.setPlaceholder(placeholder)
  }, [component, placeholder])

  useEffect(() => {
    valueRef.current = value
    if (!component) return
    const input = component.inputEl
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
    component.setValue(value)
  }, [component, value])

  useEffect(() => {
    if (!component) return
    const input = component.inputEl
    const handleBlur = () => {
      const flushed = flushPending()
      if (!skippedValueRef.current) return
      skippedValueRef.current = false
      if (!flushed) {
        component.setValue(valueRef.current)
      }
    }
    input.addEventListener('blur', handleBlur)
    return () => input.removeEventListener('blur', handleBlur)
  }, [component, flushPending])

  return {
    containerRef,
    component,
    flushPending,
    getValue,
  }
}
