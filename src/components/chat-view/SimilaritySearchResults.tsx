import path from 'path-browserify'

import { SelectEmbedding } from '../../database/schema'
import { getParentFolderPath } from '../../utils/chat/mentionable-path'
import { Disclosure } from '../common/Disclosure'
import { FileLinkButton } from '../common/FileLinkButton'

export function SimiliartySearchItem({
  chunk,
}: {
  chunk: Omit<SelectEmbedding, 'embedding'> & {
    similarity: number
  }
}) {
  const parentFolderPath = getParentFolderPath(chunk.path)

  return (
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
          {path.basename(chunk.path)}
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
  )
}

export default function SimilaritySearchResults({
  similaritySearchResults,
}: {
  similaritySearchResults: (Omit<SelectEmbedding, 'embedding'> & {
    similarity: number
  })[]
}) {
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
      {similaritySearchResults.map((chunk) => (
        <SimiliartySearchItem key={chunk.id} chunk={chunk} />
      ))}
    </Disclosure>
  )
}
