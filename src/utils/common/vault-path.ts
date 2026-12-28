/**
 * Joins vault-relative POSIX path segments using forward slashes, ignoring
 * empty segments, `"."`, and stray leading, trailing, or duplicate slashes.
 */
export function joinVaultPath(...segments: string[]): string {
  const parts: string[] = []
  for (const segment of segments) {
    for (const part of segment.split('/')) {
      if (part.length === 0 || part === '.') {
        continue
      }
      parts.push(part)
    }
  }
  return parts.join('/')
}

/**
 * Returns the final path segment of a POSIX vault path, stripping trailing
 * slashes and returning an empty string for `""` or `"/"`.
 */
export function getVaultBasename(vaultPath: string): string {
  const trimmed = vaultPath.replace(/\/+$/, '')
  if (trimmed.length === 0) {
    return ''
  }
  const lastSlash = trimmed.lastIndexOf('/')
  return lastSlash === -1 ? trimmed : trimmed.slice(lastSlash + 1)
}
