import styled from 'styled-components'

import { Button } from '#/components/ui'
import { color, space, typeVar } from '#/theme/generated/tokens'

type Props = {
  /** The field's label, as the operator reads it. */
  label: string
  /** What the field holds now. */
  now: string
  disabled?: boolean
  onKeep: () => void
  onTake: () => void
}

/**
 * A stock field saved by someone else since the operator began editing it. Nothing is saved over
 * it until they keep their value or take the new one.
 */
export function StockFieldChanged({ label, now, disabled = false, onKeep, onTake }: Props) {
  return (
    <Changed role="group" aria-label={`${label} changed since you started editing`}>
      <span>Changed since you started editing: now {now}.</span>
      <Button size="sm" variant="ghost" disabled={disabled} onClick={onTake}>
        Take the new value
      </Button>
      <Button size="sm" disabled={disabled} onClick={onKeep}>
        Keep mine
      </Button>
    </Changed>
  )
}

const Changed = styled.div`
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
