import { Tiktoken, TiktokenBPE } from 'js-tiktoken/lite'
import * as cl100kBaseModule from 'js-tiktoken/ranks/cl100k_base'

// TODO: Replace js-tiktoken with tiktoken library for better performance
// Note: tiktoken uses WebAssembly, requiring esbuild configuration

const cl100kBase: TiktokenBPE =
  'default' in cl100kBaseModule
    ? cl100kBaseModule.default
    : (cl100kBaseModule as unknown as TiktokenBPE)

let encoder: Tiktoken | null = null

// Caution: tokenCount is computationally expensive for large inputs.
// Frequent use, especially on large files, may significantly impact performance.
export async function tokenCount(text: string): Promise<number> {
  encoder ??= new Tiktoken(cl100kBase)
  // Special tokens in the text are counted as plain text
  return encoder.encode(text, [], []).length
}

export async function truncateToTokenBudget(
  text: string,
  maxTokens: number,
  truncationNotice = '',
): Promise<string> {
  if (maxTokens <= 0) {
    return ''
  }
  encoder ??= new Tiktoken(cl100kBase)
  const tokens = encoder.encode(text, [], [])
  if (tokens.length <= maxTokens) {
    return text
  }

  const noticeTokens = truncationNotice
    ? encoder.encode(truncationNotice, [], [])
    : []
  const useNotice =
    truncationNotice.length > 0 && noticeTokens.length < maxTokens
  let keepCount = useNotice ? maxTokens - noticeTokens.length : maxTokens
  let decoded = encoder.decode(tokens.slice(0, keepCount))
  while (
    keepCount > 0 &&
    decoded.endsWith('\uFFFD') &&
    !text.endsWith('\uFFFD')
  ) {
    keepCount -= 1
    decoded = encoder.decode(tokens.slice(0, keepCount))
  }
  return useNotice ? `${decoded}${truncationNotice}` : decoded
}
