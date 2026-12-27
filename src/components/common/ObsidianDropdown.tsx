import { DropdownComponent } from 'obsidian'
import { useEffect, useRef, useState } from 'react'

import { useObsidianSetting } from './ObsidianSetting'

type ObsidianDropdownProps = {
  value: string
  options: Record<string, string>
  onChange: (value: string) => void
}

function areOptionsEqual(
  a: Record<string, string> | null,
  b: Record<string, string>,
): boolean {
  if (a === b) return true
  if (!a) return false
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i]
    if (key !== keysB[i] || a[key] !== b[key]) {
      return false
    }
  }
  return true
}

export function ObsidianDropdown({
  value,
  options,
  onChange,
}: ObsidianDropdownProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const { setting } = useObsidianSetting()
  const [dropdownComponent, setDropdownComponent] =
    useState<DropdownComponent | null>(null)
  const onChangeRef = useRef(onChange)
  const prevComponentRef = useRef<DropdownComponent | null>(null)
  const prevOptionsRef = useRef<Record<string, string> | null>(null)
  const prevValueRef = useRef<string | null>(null)

  useEffect(() => {
    if (setting) {
      let newDropdownComponent: DropdownComponent | null = null
      setting.addDropdown((component) => {
        newDropdownComponent = component
      })
      setDropdownComponent(newDropdownComponent)

      return () => {
        newDropdownComponent?.selectEl.remove()
      }
    } else if (containerRef.current) {
      const newDropdownComponent = new DropdownComponent(containerRef.current)
      setDropdownComponent(newDropdownComponent)

      return () => {
        newDropdownComponent?.selectEl.remove()
      }
    }
  }, [setting])

  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    if (!dropdownComponent) return
    dropdownComponent.onChange((v) => onChangeRef.current(v))
  }, [dropdownComponent])

  useEffect(() => {
    if (!dropdownComponent) return

    const isNewComponent = prevComponentRef.current !== dropdownComponent
    const optionsChanged =
      isNewComponent || !areOptionsEqual(prevOptionsRef.current, options)

    if (optionsChanged) {
      dropdownComponent.selectEl.empty()
      dropdownComponent.addOptions(options)
      dropdownComponent.setValue(value)
      prevComponentRef.current = dropdownComponent
      prevOptionsRef.current = options
      prevValueRef.current = value
      return
    }

    if (prevValueRef.current !== value) {
      dropdownComponent.setValue(value)
      prevValueRef.current = value
    }
  }, [dropdownComponent, options, value])

  return <div ref={containerRef} />
}
