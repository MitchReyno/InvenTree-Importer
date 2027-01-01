import styled from 'styled-components'
import { Button, Dialog } from '#/components/ui'
import { space } from '#/theme/generated/tokens'

type Props = {
  /** Whether a save was sent: `unknown` may still apply, `applied` did and only its read failed. */
  sent: 'none' | 'unknown' | 'applied'
  /** How many unsaved changes leaving throws away. */
  count: number
  /** The held credentials among them, such as "Claude’s checked new key". */
  held: readonly string[]
  onKeep: () => void
  onLeave: () => void
}

function listed(names: readonly string[]) {
  if (names.length < 2) {
    return names[0] ?? ''
  }

  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

function changes(count: number) {
  return count === 1 ? '1 unsaved change' : `${count} unsaved changes`
}

const TITLE = {
  unknown: 'Leave before this save is confirmed?',
  applied: 'Leave Agent settings?',
} as const

const SENT = {
  unknown:
    'The save you sent may still be applied. Open Agent settings again to see what is saved.',
  // TODO(#1010): also shown while that read is still running, after a retry's receipt.
  applied: 'Your save was applied, but the settings couldn’t be read back.',
} as const

/**
 * Asked when the operator would leave Settings › Agents with unsaved changes or a save whose
 * outcome isn't shown yet. It says what leaving drops, and never that a sent save is discarded.
 */
export function LeaveDialog({ sent, count, held, onKeep, onLeave }: Props) {
  const dropped = held.length > 0 ? ` ${listed(held)} will be thrown away too.` : ''

  return (
    <Dialog title={sent === 'none' ? `Discard ${changes(count)}?` : TITLE[sent]} onClose={onKeep}>
      <Body>
        {sent === 'none' ? (
          <p>Your changes to Agent settings haven’t been saved.{dropped}</p>
        ) : (
          <p>
            {SENT[sent]}
            {count > 0 &&
              ` ${count === 1 ? '1 change' : `${count} changes`} made since ${count === 1 ? 'hasn’t' : 'haven’t'} been sent and will be discarded.`}
            {count > 0 && dropped}
          </p>
        )}
        <Actions>
          <Button variant="primary" onClick={onKeep}>
            Keep editing
          </Button>
          <Button onClick={onLeave}>{sent === 'none' ? 'Discard and leave' : 'Leave'}</Button>
        </Actions>
      </Body>
    </Dialog>
  )
}

const Body = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[5]};

  p {
    margin: 0;
  }
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
`
