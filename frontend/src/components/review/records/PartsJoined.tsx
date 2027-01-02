import { SavedElsewhere } from '#/components/ui'

type Props = {
  /** What the Parts share, as the operator reads it. */
  label: string
  /** The Parts that began using the record since the operator chose, by name. */
  parts: readonly string[]
  disabled: boolean
  onKeep: () => void
  onTake: () => void
}

/** Parts an edit across Parts would now change too: applied to only once the operator says so. */
export function PartsJoined({ label, parts, disabled, onKeep, onTake }: Props) {
  return parts.length ? (
    <SavedElsewhere
      label={label}
      now={`also used by ${parts.join(', ')}`}
      disabled={disabled}
      onKeep={onKeep}
      onTake={onTake}
    />
  ) : null
}
