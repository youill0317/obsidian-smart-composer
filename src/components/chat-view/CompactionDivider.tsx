export type CompactionDividerProps = {
  label: string
}

export default function CompactionDivider({ label }: CompactionDividerProps) {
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
