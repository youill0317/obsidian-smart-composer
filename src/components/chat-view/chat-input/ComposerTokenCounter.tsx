import * as Tooltip from '@radix-ui/react-tooltip'

import { ExcludedMentionableType } from './useComposerTokenCount'

export type ComposerTokenCounterProps = {
  draftTokens: number
  attachedFileTokens: number
  thresholdTokens: number
  exceedsRagThreshold: boolean
  isApproximate: boolean
  latestPromptTokens: number | null
  excludedMentionables?: ExcludedMentionableType[]
}

export type TokenBreakdownLine = {
  label: string
  value: string
}

const EXCLUDED_MENTIONABLE_LABELS: Record<ExcludedMentionableType, string> = {
  vault: '@vault',
  url: 'URLs',
  image: 'images',
}

export function formatCompactTokenCount(tokens: number): string {
  const safeTokens = Math.max(0, Math.round(tokens))
  if (safeTokens < 1000) {
    return `${safeTokens}`
  }
  if (safeTokens < 100_000) {
    return `${(safeTokens / 1000).toFixed(1).replace(/\.0$/, '')}k`
  }
  if (safeTokens < 1_000_000) {
    return `${Math.round(safeTokens / 1000)}k`
  }
  return `${(safeTokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

export function formatExactTokenCount(tokens: number): string {
  return Math.max(0, Math.round(tokens)).toLocaleString('en-US')
}

export function formatTokenCounterLabel({
  draftTokens,
  attachedFileTokens,
  latestPromptTokens,
  excludedMentionables = [],
}: Pick<
  ComposerTokenCounterProps,
  | 'draftTokens'
  | 'attachedFileTokens'
  | 'latestPromptTokens'
  | 'excludedMentionables'
>): string | null {
  const totalDraftTokens = draftTokens + attachedFileTokens
  if (totalDraftTokens > 0) {
    return `~${formatCompactTokenCount(totalDraftTokens)} tok`
  }
  if (latestPromptTokens !== null) {
    return `${formatCompactTokenCount(latestPromptTokens)} tok`
  }
  if (excludedMentionables.length > 0) {
    return '~0 tok'
  }
  return null
}

export function getTokenBreakdownLines({
  draftTokens,
  attachedFileTokens,
  thresholdTokens,
  exceedsRagThreshold,
  isApproximate,
  latestPromptTokens,
  excludedMentionables = [],
}: ComposerTokenCounterProps): {
  rows: TokenBreakdownLine[]
  notes: string[]
} {
  const rows: TokenBreakdownLine[] = [
    {
      label: 'Draft',
      value: `~${formatExactTokenCount(draftTokens)} tok`,
    },
    {
      label: 'Attached context',
      value: `~${formatExactTokenCount(attachedFileTokens)} / ${formatExactTokenCount(thresholdTokens)} tok${exceedsRagThreshold ? ' (RAG)' : ''}`,
    },
  ]

  if (latestPromptTokens !== null) {
    rows.push({
      label: 'Last prompt',
      value: `${formatExactTokenCount(latestPromptTokens)} tok`,
    })
  }

  const notes: string[] = []
  if (isApproximate) {
    notes.push('Estimated for large input (>100k chars)')
  }
  if (excludedMentionables.length > 0) {
    const labels = excludedMentionables.map(
      (type) => EXCLUDED_MENTIONABLE_LABELS[type],
    )
    notes.push(`Excludes ${labels.join(', ')} from local count`)
  }

  return { rows, notes }
}

export function ComposerTokenCounter(props: ComposerTokenCounterProps) {
  const label = formatTokenCounterLabel(props)
  if (label === null) {
    return null
  }

  const { rows, notes } = getTokenBreakdownLines(props)

  return (
    <Tooltip.Provider delayDuration={0}>
      <Tooltip.Root>
        <Tooltip.Trigger asChild>
          <span
            className="smtcmp-chat-user-input-token-counter"
            tabIndex={0}
            aria-label={`Estimated tokens: ${label}`}
          >
            {label}
          </span>
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Content
            className="smtcmp-tooltip-content smtcmp-token-counter-tooltip"
            side="top"
            sideOffset={4}
          >
            <div className="smtcmp-token-counter-tooltip-rows">
              {rows.map((row) => (
                <div
                  key={row.label}
                  className="smtcmp-token-counter-tooltip-row"
                >
                  <span className="smtcmp-token-counter-tooltip-label">
                    {row.label}
                  </span>
                  <span className="smtcmp-token-counter-tooltip-value">
                    {row.value}
                  </span>
                </div>
              ))}
            </div>
            {notes.length > 0 && (
              <div className="smtcmp-token-counter-tooltip-notes">
                {notes.map((note) => (
                  <div key={note}>{note}</div>
                ))}
              </div>
            )}
          </Tooltip.Content>
        </Tooltip.Portal>
      </Tooltip.Root>
    </Tooltip.Provider>
  )
}
