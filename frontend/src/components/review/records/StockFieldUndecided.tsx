import styled from 'styled-components'

import { Button } from '#/components/ui'
import { color, space, typeVar } from '#/theme/generated/tokens'

type Props = {
  /** The field's label, as the operator reads it. */
  label: string
  /** The lot's own mode for the field: `unknown` after merged lots disagreed, or `clear`. */
  mode: 'unknown' | 'clear'
  /** The batch default the field would take, if any. */
  fallback: string | undefined
  /** A save is in flight; a choice made now would be lost when it resets the edits. */
  disabled?: boolean
  onInherit: () => void
}

/**
 * A stock field the lot holds as unknown or cleared, which shows as empty text but doesn't take
 * the batch default. Saying so keeps a value the merged lots disagreed on from looking decided.
 */
export function StockFieldUndecided({ label, mode, fallback, disabled = false, onInherit }: Props) {
  // With no default, a cleared field and an inherited one both add nothing.
  if (mode === 'clear' && !fallback) {
    return null
  }
  return (
    <Note
      role="group"
      aria-label={`${label} is ${mode === 'unknown' ? 'undecided' : 'set to none'}`}
    >
      <span>
        {mode === 'unknown'
          ? 'The merged lots disagreed on this. Choose a value; until then the stock is added without one.'
          : 'None for this lot, not the batch default.'}
      </span>
      <Button size="sm" variant="ghost" disabled={disabled} onClick={onInherit}>
        {fallback ? `Use the batch default: ${fallback}` : 'Leave it unset'}
      </Button>
    </Note>
  )
}

const Note = styled.div`
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
  padding: ${space[3]};
  border-radius: ${space[2]};
  background: ${color.warnWeak};
  color: ${color.warn};
  font-size: ${typeVar.small.size};
`
