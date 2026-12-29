import { ChevronDown, ChevronRight } from 'lucide-react'
import { useId, useState } from 'react'

import { SelectEmbedding } from '../../database/schema'
import { getParentFolderPath } from '../../utils/chat/mentionable-path'
import { getVaultBasename } from '../../utils/common/vault-path'
import { Disclosure } from '../common/Disclosure'
import { FileLinkButton } from '../common/FileLinkButton'

export function SimiliartySearchItem({
  chunk,
}: {
  chunk: Omit<SelectEmbedding, 'embedding'> & {
    similarity: number
  }
}) {
  const [isExcerptOpen, setIsExcerptOpen] = useState(false)
  const excerptId = useId()
  const parentFolderPath = getParentFolderPath(chunk.path)
  const filename = getVaultBasename(chunk.path)
  const excerptContent =
    typeof chunk.content === 'string' ? chunk.content.trim() : ''
  const hasExcerpt = excerptContent.length > 0

  return (
    <div className="smtcmp-similarity-search-item-container">
      <div className="smtcmp-similarity-search-item-row">
        {hasExcerpt && (
          <button
            type="button"
            className="smtcmp-similarity-search-item__toggle"
            aria-expanded={isExcerptOpen}
            aria-controls={excerptId}
            aria-label={
              isExcerptOpen
                ? `Collapse excerpt for ${filename}`
                : `Expand excerpt for ${filename}`
            }
            onClick={() => setIsExcerptOpen((prev) => !prev)}
          >
            {isExcerptOpen ? (
              <ChevronDown size={14} aria-hidden="true" />
            ) : (
              <ChevronRight size={14} aria-hidden="true" />
            )}
          </button>
        )}
        <FileLinkButton
          path={chunk.path}
          startLine={chunk.metadata.startLine}
          className="smtcmp-similarity-search-item"
        >
          <span className="smtcmp-similarity-search-item__similarity">
            {/* Stored chat history is not schema-checked; never throw here. */}
            {Number(chunk.similarity).toFixed(3)}
          </span>
          <span className="smtcmp-similarity-search-item__path">
            <span className="smtcmp-similarity-search-item__filename">
              {filename}
            </span>
            {parentFolderPath && (
              <span className="smtcmp-similarity-search-item__folder">
                {parentFolderPath}
              </span>
            )}
          </span>
          <span className="smtcmp-similarity-search-item__line-numbers">
            {`${chunk.metadata.startLine} - ${chunk.metadata.endLine}`}
          </span>
        </FileLinkButton>
      </div>
      {hasExcerpt && isExcerptOpen && (
        <div id={excerptId} className="smtcmp-similarity-search-item__excerpt">
          {excerptContent}
        </div>
      )}
    </div>
  )
}

const DEFAULT_EMPTY_REASON =
  'No matching snippets met the minimum similarity threshold.'

export default function SimilaritySearchResults({
  similaritySearchResults,
  emptyReason,
  excludedCount,
  onSearchExcludedOnce,
}: {
  similaritySearchResults: (Omit<SelectEmbedding, 'embedding'> & {
    similarity: number
  })[]
  emptyReason?: string
  excludedCount?: number
  onSearchExcludedOnce?: () => void
}) {
  const hasExcludedNotes =
    typeof excludedCount === 'number' && excludedCount > 0

  return (
    <Disclosure
      className="smtcmp-similarity-search-results"
      triggerClassName="smtcmp-similarity-search-results__trigger"
      panelStyle={{
        display: 'flex',
        flexDirection: 'column',
      }}
      chevron="leading"
      trigger={
        <span>
          Show Referenced Documents ({similaritySearchResults.length})
        </span>
      }
    >
      {similaritySearchResults.length === 0 ? (
        <div className="smtcmp-similarity-search-results__empty">
          <span>{emptyReason ?? DEFAULT_EMPTY_REASON}</span>
          {hasExcludedNotes && onSearchExcludedOnce && (
            <button
              type="button"
              className="smtcmp-similarity-search-results__excluded-action"
              onClick={onSearchExcludedOnce}
            >
              Search excluded once
            </button>
          )}
        </div>
      ) : (
        <>
          {similaritySearchResults.map((chunk) => (
            <SimiliartySearchItem key={chunk.id} chunk={chunk} />
          ))}
          {hasExcludedNotes && (
            <div className="smtcmp-similarity-search-results__excluded-note">
              <span>
                {`${excludedCount} excluded ${excludedCount === 1 ? 'note' : 'notes'} skipped by RAG patterns.`}
              </span>
              {onSearchExcludedOnce && (
                <button
                  type="button"
                  className="smtcmp-similarity-search-results__excluded-action"
                  onClick={onSearchExcludedOnce}
                >
                  Search excluded once
                </button>
              )}
            </div>
          )}
        </>
      )}
    </Disclosure>
  )
}
