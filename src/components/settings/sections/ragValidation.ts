import { RAG_OPTION_LIMITS } from '../../../settings/schema/setting.types'

export type RAGNumericField =
  | 'chunkSize'
  | 'thresholdTokens'
  | 'minSimilarity'
  | 'limit'

export const RAG_NUMERIC_FIELDS: readonly RAGNumericField[] = [
  'chunkSize',
  'thresholdTokens',
  'minSimilarity',
  'limit',
]

export type RAGValidationResult =
  | { valid: true; value: number }
  | { valid: false; error: string }

const INTEGER_PATTERN = /^-?\d+$/
const DECIMAL_PATTERN = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/

export function getRAGFieldErrors(
  inputs: Record<RAGNumericField, string>,
): Partial<Record<RAGNumericField, string>> {
  const errors: Partial<Record<RAGNumericField, string>> = {}
  for (const field of RAG_NUMERIC_FIELDS) {
    const result = validateRAGNumericField(field, inputs[field])
    if (!result.valid) {
      errors[field] = result.error
    }
  }
  return errors
}

export function validateRAGNumericField(
  field: RAGNumericField,
  rawValue: string,
): RAGValidationResult {
  const trimmed = rawValue.trim()

  switch (field) {
    case 'chunkSize': {
      const { min, max } = RAG_OPTION_LIMITS.chunkSize
      if (!INTEGER_PATTERN.test(trimmed)) {
        return {
          valid: false,
          error: `Enter a whole number between ${min.toLocaleString()} and ${max.toLocaleString()} characters.`,
        }
      }
      const value = Number(trimmed)
      if (!Number.isSafeInteger(value) || value < min || value > max) {
        return {
          valid: false,
          error: `Chunk size must be between ${min.toLocaleString()} and ${max.toLocaleString()} characters.`,
        }
      }
      return { valid: true, value }
    }

    case 'thresholdTokens': {
      const { min, max } = RAG_OPTION_LIMITS.thresholdTokens
      if (!INTEGER_PATTERN.test(trimmed)) {
        return {
          valid: false,
          error: `Enter a whole number between ${min.toLocaleString()} and ${max.toLocaleString()} tokens.`,
        }
      }
      const value = Number(trimmed)
      if (!Number.isSafeInteger(value) || value < min || value > max) {
        return {
          valid: false,
          error: `Threshold tokens must be between ${min.toLocaleString()} and ${max.toLocaleString()} tokens.`,
        }
      }
      return { valid: true, value }
    }

    case 'minSimilarity': {
      const { min, max } = RAG_OPTION_LIMITS.minSimilarity
      if (!DECIMAL_PATTERN.test(trimmed)) {
        return {
          valid: false,
          error: `Enter a decimal score between ${min.toFixed(1)} and ${max.toFixed(1)}.`,
        }
      }
      const value = Number(trimmed)
      if (!Number.isFinite(value) || value < min || value > max) {
        return {
          valid: false,
          error: `Minimum similarity must be between ${min.toFixed(1)} and ${max.toFixed(1)}.`,
        }
      }
      return { valid: true, value }
    }

    case 'limit': {
      const { min, max } = RAG_OPTION_LIMITS.limit
      if (!INTEGER_PATTERN.test(trimmed)) {
        return {
          valid: false,
          error: `Enter a whole number between ${min} and ${max} results.`,
        }
      }
      const value = Number(trimmed)
      if (!Number.isSafeInteger(value) || value < min || value > max) {
        return {
          valid: false,
          error: `Limit must be between ${min} and ${max} results.`,
        }
      }
      return { valid: true, value }
    }
  }
}
