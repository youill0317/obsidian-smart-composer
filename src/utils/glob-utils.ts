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

export const findFilesMatchingPatterns = async (
  patterns: string[],
  vault: Vault,
) => {
  const matchers = compileGlobPatterns(patterns)
  const files = vault.getMarkdownFiles()
  return files.filter((file) => matchesAnyGlob(file.path, matchers))
}
