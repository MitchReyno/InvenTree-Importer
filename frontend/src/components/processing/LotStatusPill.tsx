import type { SessionLotStatus } from '#/processing/source'
import { StatePill, type WorkState } from '#/components/ui'
import { workPill, workState } from '#/header/workSegments'

/** How a lot that has left the session reads: its outcome there, not its job's state now. */
const LEFT: Record<
  Extract<SessionLotStatus, { kind: 'left' }>['how'],
  { state: WorkState; label: string }
> = {
  released: { state: 'not_started', label: 'Left this session' },
  finished: { state: 'done', label: 'Done' },
  cancelled: { state: 'not_started', label: 'Cancelled' },
  failed: { state: 'failed', label: 'Failed' },
}

/** Where one lot stands in a group's session. */
export function LotStatusPill({ status, paused }: { status: SessionLotStatus; paused: boolean }) {
  switch (status.kind) {
    case 'job':
      return status.state === 'unclaimed' ? (
        <StatePill state={workState(status.state, { paused })} label="Waiting for a session" />
      ) : (
        <StatePill
          {...workPill(status.state, status.sessionState ?? null, {
            paused,
            continuation: status.continuation,
          })}
        />
      )
    case 'held':
      return <StatePill state="queued" label="Waiting on Match" />
    case 'left':
      return <StatePill state={LEFT[status.how].state} label={LEFT[status.how].label} />
  }
}
