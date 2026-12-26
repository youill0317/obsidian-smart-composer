import { ChevronDown, ChevronUp } from 'lucide-react'

import { Disclosure } from '../common/Disclosure'

import { ObsidianMarkdown } from './ObsidianMarkdown'

export type CompactionDividerProps = {
  label: string
  summary?: string
  customInstructions?: string
}

export default function CompactionDivider({
  label,
  summary,
  customInstructions,
}: CompactionDividerProps) {
  const trimmedSummary = summary?.trim()
  const trimmedInstructions = customInstructions?.trim()

  if (!trimmedSummary) {
    return (
      <div
        className="smtcmp-compaction-divider"
        role="separator"
        aria-label={label}
      >
        <span className="smtcmp-compaction-divider-line" aria-hidden="true" />
        <span className="smtcmp-compaction-divider-label">{label}</span>
        <span className="smtcmp-compaction-divider-line" aria-hidden="true" />
      </div>
    )
  }

  return (
    <Disclosure
      className="smtcmp-compaction-divider-disclosure"
      triggerClassName="smtcmp-compaction-divider smtcmp-compaction-divider-toggle"
      panelClassName="smtcmp-compaction-divider-panel"
      trigger={(isOpen) => (
        <>
          <span className="smtcmp-compaction-divider-line" aria-hidden="true" />
          <span className="smtcmp-compaction-divider-label-group">
            <span className="smtcmp-compaction-divider-label">{label}</span>
            {isOpen ? (
              <ChevronUp
                size={12}
                className="smtcmp-compaction-divider-chevron"
                aria-hidden="true"
              />
            ) : (
              <ChevronDown
                size={12}
                className="smtcmp-compaction-divider-chevron"
                aria-hidden="true"
              />
            )}
          </span>
          <span className="smtcmp-compaction-divider-line" aria-hidden="true" />
        </>
      )}
    >
      {trimmedInstructions && (
        <div className="smtcmp-compaction-divider-instructions">
          <span className="smtcmp-compaction-divider-instructions-label">
            Focus:
          </span>{' '}
          {trimmedInstructions}
        </div>
      )}
      <ObsidianMarkdown content={trimmedSummary} scale="xs" />
    </Disclosure>
  )
}
