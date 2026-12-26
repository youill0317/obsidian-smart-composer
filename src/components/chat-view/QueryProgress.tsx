import { AlertCircle } from 'lucide-react'

import {
  RAGErrorSummary,
  formatProviderDisplayName,
} from '../../core/rag/ragErrors'
import { SelectEmbedding } from '../../database/schema'
import DotLoader from '../common/DotLoader'

export type QueryProgressState =
  | {
      type: 'reading-mentionables'
    }
  | {
      type: 'indexing'
      indexProgress: IndexProgress
    }
  | {
      type: 'querying'
    }
  | {
      type: 'querying-done'
      queryResult: (Omit<SelectEmbedding, 'embedding'> & {
        similarity: number
      })[]
    }
  | {
      type: 'error'
      error: RAGErrorSummary
    }
  | {
      type: 'idle'
    }

export type IndexProgress = {
  completedChunks: number
  totalChunks: number
  totalFiles: number
  waitingForRateLimit?: boolean
}

export type QueryProgressProps = {
  state: QueryProgressState
  onCancel?: () => void
  onOpenSettings?: () => void
  onRetry?: () => void
  onSendWithoutVaultSearch?: () => void
}

function formatSimilarityScore(similarity: number): string {
  if (!Number.isFinite(similarity)) {
    return '0.0%'
  }
  return `${(similarity * 100).toFixed(1)}%`
}

// TODO: Update style
export default function QueryProgress({
  state,
  onCancel,
  onOpenSettings,
  onRetry,
  onSendWithoutVaultSearch,
}: QueryProgressProps) {
  switch (state.type) {
    case 'idle':
      return null
    case 'reading-mentionables':
      return (
        <div className="smtcmp-query-progress">
          <p>
            Reading mentioned files
            <DotLoader />
          </p>
        </div>
      )
    case 'indexing': {
      const fileCount = state.indexProgress.totalFiles
      return (
        <div className="smtcmp-query-progress">
          <div className="smtcmp-query-progress-header">
            <p>
              {`Indexing ${fileCount} ${fileCount === 1 ? 'file' : 'files'}`}
              <DotLoader />
            </p>
            {onCancel && (
              <button
                type="button"
                className="smtcmp-query-progress-cancel"
                onClick={onCancel}
              >
                Cancel
              </button>
            )}
          </div>
          <p className="smtcmp-query-progress-detail">{`${state.indexProgress.completedChunks}/${state.indexProgress.totalChunks} chunks indexed`}</p>
          {state.indexProgress.waitingForRateLimit && (
            <p className="smtcmp-query-progress-detail">
              Waiting for rate limit to reset...
            </p>
          )}
        </div>
      )
    }
    case 'querying':
      return (
        <div className="smtcmp-query-progress">
          <p>
            Querying the vault
            <DotLoader />
          </p>
        </div>
      )
    case 'querying-done':
      return (
        <div className="smtcmp-query-progress">
          <p>
            Reading related files
            <DotLoader />
          </p>
          {state.queryResult.map((result) => (
            <div key={result.id}>
              <p>{result.path}</p>
              <p>{formatSimilarityScore(result.similarity)}</p>
            </div>
          ))}
        </div>
      )
    case 'error': {
      const { error } = state
      const providerDisplay = formatProviderDisplayName({
        providerId: error.providerId,
        providerLabel: error.providerLabel,
      })
      const metadataParts = [
        providerDisplay ? `Provider: ${providerDisplay}` : null,
        error.httpStatus ? `HTTP ${error.httpStatus}` : null,
        error.failedFileCount
          ? `${error.failedFileCount} ${error.failedFileCount === 1 ? 'file' : 'files'} failed`
          : null,
      ].filter((part): part is string => part !== null)

      return (
        <div className="smtcmp-rag-error-card" role="alert">
          <div className="smtcmp-rag-error-card-header">
            <AlertCircle size={16} />
            <span>{error.title}</span>
          </div>
          <p className="smtcmp-rag-error-card-message">{error.message}</p>
          {metadataParts.length > 0 && (
            <p className="smtcmp-rag-error-card-meta">
              {metadataParts.join(' · ')}
            </p>
          )}
          <div className="smtcmp-rag-error-card-actions">
            {error.canOpenSettings && onOpenSettings && (
              <button
                type="button"
                className="mod-cta"
                onClick={onOpenSettings}
              >
                Open RAG Settings
              </button>
            )}
            {error.canRetry && onRetry && (
              <button type="button" onClick={onRetry}>
                Retry Vault Search
              </button>
            )}
            {onSendWithoutVaultSearch && (
              <button type="button" onClick={onSendWithoutVaultSearch}>
                Send without Vault Search
              </button>
            )}
          </div>
        </div>
      )
    }
  }
}
