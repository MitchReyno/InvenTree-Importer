import styled from 'styled-components'
import { Button, Dialog } from '#/components/ui'
import { space } from '#/theme/generated/tokens'

type Props = {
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

/** Asked when the operator would leave Settings › Agents with unsaved changes. */
export function LeaveDialog({ count, held, onKeep, onLeave }: Props) {
  const title = count === 1 ? 'Discard 1 unsaved change?' : `Discard ${count} unsaved changes?`

  return (
    <Dialog title={title} onClose={onKeep}>
      <Body>
        <p>
          Your changes to Agent settings haven’t been saved.
          {held.length > 0 && ` ${listed(held)} will be thrown away too.`}
        </p>
        <Actions>
          <Button variant="primary" onClick={onKeep}>
            Keep editing
          </Button>
          <Button onClick={onLeave}>Discard and leave</Button>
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
