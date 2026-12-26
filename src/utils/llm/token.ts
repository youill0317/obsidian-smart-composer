import { Tiktoken, TiktokenBPE } from 'js-tiktoken/lite'
import * as cl100kBaseModule from 'js-tiktoken/ranks/cl100k_base'

// TODO: Replace js-tiktoken with tiktoken library for better performance
// Note: tiktoken uses WebAssembly, requiring esbuild configuration

const cl100kBase: TiktokenBPE =
  'default' in cl100kBaseModule
    ? cl100kBaseModule.default
    : (cl100kBaseModule as unknown as TiktokenBPE)

let encoder: Tiktoken | null = null

// Maximum UTF-8 byte length of any single token in the cl100k_base vocabulary.
export const MAX_CL100K_TOKEN_BYTES = 128

// Caution: tokenCount is computationally expensive for large inputs.
// Frequent use, especially on large files, may significantly impact performance.
export async function tokenCount(text: string): Promise<number> {
  encoder ??= new Tiktoken(cl100kBase)
  // Special tokens in the text are counted as plain text
  return encoder.encode(text, [], []).length
}
