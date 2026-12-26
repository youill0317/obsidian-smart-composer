import { RAGErrorSummary, RAGFailedFile } from '../core/rag/ragErrors'

type EmbeddingPurpose = 'query' | 'document'

export type EmbeddingRequestOptions = {
  purpose?: EmbeddingPurpose
  signal?: AbortSignal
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
  cancelled?: boolean
}

export type EmbeddingDbStats = {
  model: string
  rowCount: number
  totalDataBytes: number
}
