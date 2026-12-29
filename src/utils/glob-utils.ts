import { Minimatch } from 'minimatch'
import { Vault } from 'obsidian'

export const compileGlobPatterns = (patterns: string[]): Minimatch[] => {
  return patterns.map((pattern) => new Minimatch(pattern))
}

export const matchesAnyGlob = (
  filePath: string,
  matchers: Minimatch[],
): boolean => {
  return matchers.some((matcher) => matcher.match(filePath))
}

export type CompiledIndexPatterns = {
  excludeMatchers: Minimatch[]
  includeMatchers: Minimatch[]
}

export const compileIndexPatterns = ({
  excludePatterns,
  includePatterns,
}: {
  excludePatterns: string[]
  includePatterns: string[]
}): CompiledIndexPatterns => ({
  excludeMatchers: compileGlobPatterns(excludePatterns),
  includeMatchers: compileGlobPatterns(includePatterns),
})

export const matchesIndexPatterns = (
  filePath: string,
  { excludeMatchers, includeMatchers }: CompiledIndexPatterns,
): boolean => {
  if (matchesAnyGlob(filePath, excludeMatchers)) {
    return false
  }
  return (
    includeMatchers.length === 0 || matchesAnyGlob(filePath, includeMatchers)
  )
}

export const findFilesMatchingPatterns = async (
  patterns: string[],
  vault: Vault,
) => {
  const matchers = compileGlobPatterns(patterns)
  const files = vault.getMarkdownFiles()
  return files.filter((file) => matchesAnyGlob(file.path, matchers))
}
