export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true
  }

  if (Number.isNaN(a) && Number.isNaN(b)) {
    return true
  }

  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object'
  ) {
    return false
  }

  const aIsArray = Array.isArray(a)
  const bIsArray = Array.isArray(b)
  if (aIsArray || bIsArray) {
    if (!aIsArray || !bIsArray || a.length !== b.length) {
      return false
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) {
        return false
      }
    }
    return true
  }

  if (a instanceof Date || b instanceof Date) {
    if (!(a instanceof Date) || !(b instanceof Date)) {
      return false
    }
    const aTime = a.getTime()
    const bTime = b.getTime()
    return aTime === bTime || (Number.isNaN(aTime) && Number.isNaN(bTime))
  }

  const aObj = a as Record<string, unknown>
  const bObj = b as Record<string, unknown>
  const aKeys = Object.keys(aObj)
  const bKeys = Object.keys(bObj)

  if (aKeys.length !== bKeys.length) {
    return false
  }

  for (const key of aKeys) {
    if (
      !Object.prototype.hasOwnProperty.call(bObj, key) ||
      !deepEqual(aObj[key], bObj[key])
    ) {
      return false
    }
  }

  return true
}
