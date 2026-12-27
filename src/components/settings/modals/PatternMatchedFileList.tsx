import { TFile } from 'obsidian'
import { useState } from 'react'

export const DEFAULT_FILE_LIST_PAGE_SIZE = 200

type PatternMatchedFileListProps = {
  files: Pick<TFile, 'path'>[]
  pageSize?: number
}

export function PatternMatchedFileList({
  files,
  pageSize = DEFAULT_FILE_LIST_PAGE_SIZE,
}: PatternMatchedFileListProps) {
  const safePageSize = Math.max(1, pageSize)
  const [visibleCount, setVisibleCount] = useState(safePageSize)

  const visibleFiles = files.slice(0, visibleCount)
  const remainingCount = files.length - visibleFiles.length

  return (
    <div className="smtcmp-settings-pattern-files-container">
      <ul className="smtcmp-settings-pattern-files-list">
        {visibleFiles.map((file) => (
          <li key={file.path} className="smtcmp-settings-pattern-files-item">
            {file.path}
          </li>
        ))}
      </ul>
      {remainingCount > 0 && (
        <div className="smtcmp-settings-pattern-files-footer">
          <span>
            Showing {visibleFiles.length} of {files.length} files
          </span>
          <button
            type="button"
            className="smtcmp-settings-pattern-files-show-more"
            onClick={() => setVisibleCount((prev) => prev + safePageSize)}
          >
            Show more
          </button>
        </div>
      )}
    </div>
  )
}
