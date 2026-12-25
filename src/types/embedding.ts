import { RAGErrorSummary, RAGFailedFile } from '../core/rag/ragErrors'

export type EmbeddingPurpose = 'query' | 'document'

export type EmbeddingRequestOptions = {
  purpose?: EmbeddingPurpose
}

export type EmbeddingModelClient = {
  id: string
  dimension: number
  providerId?: string
  providerLabel?: string
  validateReady?: () => void
  getEmbedding: (
    text: string,
    options?: EmbeddingRequestOptions,
  ) => Promise<number[]>
  getEmbeddings?: (
    texts: string[],
    options?: EmbeddingRequestOptions,
  ) => Promise<number[][]>
}

export type UpdateVaultIndexResult = {
  indexedFiles: number
  failedFiles: RAGFailedFile[]
  errorSummary?: RAGErrorSummary
}

export type EmbeddingDbStats = {
  model: string
  rowCount: number
  totalDataBytes: number
}
