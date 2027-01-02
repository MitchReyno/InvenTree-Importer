import type { ProcessingSnapshotDto } from '@invimport/contracts'
import { serverQueryKey } from '#/queries/scope'
import { useFreshRead } from '#/queries/useFreshRead'
import { usePushedSnapshot } from './live-progress'
import { examineLead, subjectStatuses, WORK_STEPS } from './source'
import type { ProcessingClient } from './types'
import { useRetainedPollInterval, useServerScope } from '#/context'

/** Whether the lead's running state can be shown as it is. */
export type LeadState = 'current' | 'updating' | 'unavailable'

export type SessionStatuses = {
  /** The Examine lead session's newest status line. */
  lead: string | undefined
  /** The lead session is running, so lots are still being formed. */
  leadRunning: boolean
  /** `updating` until a read after the latest session change lands; `unavailable` after a failure. */
  leadState: LeadState
  /** The status lines come from a read after the latest hint about them. */
  statusCurrent: boolean
  /** Each lot's newest line across its sessions, as "Step · line". */
  lots: ReadonlyMap<string, string>
}

const NONE: SessionStatuses = {
  lead: undefined,
  leadRunning: false,
  leadState: 'current',
  statusCurrent: true,
  lots: new Map(),
}

/**
 * Session status lines for a batch, from the processing read and the lines pushed since. A live
 * hint the pushed lines don't cover re-reads it; it polls only at the retained interval, while live updates are unavailable.
 */
export function useSessionStatuses(
  processing: ProcessingClient | undefined,
  batchId: string,
  revision: string,
): SessionStatuses {
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  // Only a setup with sessions has status lines.
  const enabled = Boolean(processing?.history)
  const fresh = useFreshRead({
    // A new capture revision is a new read; the previous lines stay until it arrives.
    queryKey: serverQueryKey(scope, 'processing', batchId, 'status', revision),
    queryFn: () => {
      if (!processing) {
        throw new Error('processing_unavailable')
      }
      return processing.read(batchId)
    },
    enabled,
    refetchInterval: pollInterval,
    // A failed read's last lines must not return as current under the next revision.
    keepPrevious: 'unless-failed',
  })
  const query = fresh.query
  const unusable = query.isError || query.fetchStatus === 'paused'
  const snapshot = usePushedSnapshot(query.data, !unusable)
  // Old lines would read as current, so a failed or paused read drops them.
  if (!enabled || unusable || !snapshot) {
    return unusable ? { ...NONE, leadState: 'unavailable' } : NONE
  }
  const statuses = statusesOf(snapshot)
  // Sorting and Finding… claim the lead is working now: shown only from a read after the latest
  // session change, which status-only traffic doesn't count as.
  const leadState: LeadState =
    fresh.nonStatusCurrent && !query.isPlaceholderData ? 'current' : 'updating'
  return {
    ...statuses,
    leadRunning: statuses.leadRunning && leadState === 'current',
    leadState,
    statusCurrent: fresh.displayCurrent && !query.isPlaceholderData,
  }
}

function statusesOf(snapshot: ProcessingSnapshotDto) {
  const lead = examineLead(snapshot)

  const label = (step: string) => WORK_STEPS.find((item) => item.step === step)?.label ?? step

  return {
    lead: lead?.latest_status?.text,
    // A cancelled or superseded attempt isn't sorting, whatever its session still reports.
    leadRunning:
      lead?.session_state === 'running' &&
      lead.state !== 'cancelled' &&
      lead.state !== 'superseded',
    lots: new Map(
      // Only live sessions' lines: a finished or ended session's last line is history.
      [...subjectStatuses(snapshot)].map(([lotId, status]) => [
        lotId,
        `${label(status.step)} · ${status.text}`,
      ]),
    ),
  }
}
