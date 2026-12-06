import styled from 'styled-components'
import type { SessionLot, SessionLotStatus } from '#/processing/source'
import { StatePill, type WorkState } from '#/components/ui'
import { workState } from '#/header/workSegments'
import { color, space, type } from '#/theme/generated/tokens'

type Props = {
  lots: readonly SessionLot[]
  paused: boolean
  /** Names the list for assistive technology, as in "Lots in Research · 3 lots". */
  label: string
}

/** How a lot that has left the session reads: its outcome there, not its job's state now. */
const LEFT: Record<
  Extract<SessionLotStatus, { kind: 'left' }>['how'],
  { state: WorkState; label: string }
> = {
  released: { state: 'not_started', label: 'Moved to another session' },
  finished: { state: 'done', label: 'Done' },
  cancelled: { state: 'not_started', label: 'Cancelled' },
  failed: { state: 'failed', label: 'Failed' },
}

function LotStatusPill({ status, paused }: { status: SessionLotStatus; paused: boolean }) {
  switch (status.kind) {
    case 'job':
      return status.state === 'unclaimed' ? (
        <StatePill state={workState(status.state, { paused })} label="Waiting for a session" />
      ) : (
        <StatePill state={workState(status.state, { paused })} />
      )
    case 'held':
      return <StatePill state="queued" label="Waiting on Match" />
    case 'left':
      return <StatePill state={LEFT[status.how].state} label={LEFT[status.how].label} />
  }
}

/** The lots a group's session serves, each with where it stands in that session. */
export function SessionLots({ lots, paused, label }: Props) {
  return (
    <LotList aria-label={label}>
      {lots.map((lot) => (
        <li key={lot.lotId}>
          <LotName>{lot.label}</LotName>
          <LotStatusPill status={lot.status} paused={paused} />
        </li>
      ))}
    </LotList>
  )
}

const LotList = styled.ul`
  display: flex;
  flex-direction: column;
  gap: ${space[2]};
  margin: 0;
  padding: 0;
  list-style: none;
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${space[3]};
  }
`

const LotName = styled.span`
  ${type.small}
  color: ${color.fg};
  overflow-wrap: anywhere;
`
