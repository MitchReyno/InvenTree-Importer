import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useServerScope, useRetainedPollInterval } from '#/context'
import { freshReads } from '#/queries/fresh-reads'
import { useReadFailed } from '#/queries/standing'
import { useReadAfterHint } from '#/queries/useReadAfterHint'
import { useRecoveryInterval } from '#/queries/useFreshRead'
import { serverQueryKey } from '#/queries/scope'
import { EarlierAttempts } from '#/components/agents/EarlierAttempts'
import type { ProcessingClient } from '#/processing/types'
import { readNewestHistory } from '#/processing/useSessionHistory'
import { earlierAttemptsOf } from '#/processing/session-history'

type Props = {
  batchId: string
  jobId: string
  /** How many sessions before its current one the job took part in, from the Processing read. */
  count: number
  /** The card's attempt, which its earlier attempts come before. */
  attemptId?: string
  history: NonNullable<ProcessingClient['history']>
}

/**
 * A step card's earlier attempts. The card may be on no loaded page of the session list, so the
 * attempts come from the job's history metadata, read when the fold first opens.
 */
export function JobEarlierAttempts({ batchId, jobId, attemptId, count, history }: Props) {
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  // The job's newest page of all its sessions, under its own key: its attempt list follows
  // session changes, not the status lines a drawer's transcript does.
  const queryKey = serverQueryKey(scope, 'processing', batchId, 'history', jobId, 'attempts')
  // Reconciliation leaves a failed read to this owner, so it retries while failed and open.
  const refetchInterval = useRecoveryInterval(queryKey, open, open ? pollInterval : false)
  const query = useQuery({
    queryKey,
    queryFn: freshReads(queryClient).track(queryKey, () =>
      readNewestHistory(history, batchId, jobId),
    ),
    enabled: open,
    refetchInterval: open ? refetchInterval : false,
  })
  const failed = useReadFailed(queryKey)
  const current = useReadAfterHint(queryKey, 'nonStatus')
  // History read before the card's attempt started describes an older state; until a read
  // names that attempt, the Processing count stands and no attempt details are shown.
  const session = query.data?.session
  const historyCurrent =
    session !== undefined &&
    (attemptId === undefined || session.attempts.some((attempt) => attempt.id === attemptId))
  // TODO(#465): earlier attempts carry no page link, so they can't be opened from here.
  const attempts = historyCurrent ? earlierAttemptsOf(session, attemptId) : undefined
  let status: 'loading' | 'failed' | undefined
  if (open && !attempts) {
    status = failed ? 'failed' : 'loading'
  }
  const behind = failed ? 'unavailable' : 'updating'

  return (
    <EarlierAttempts
      count={attempts?.length ?? count}
      attempts={attempts}
      status={status}
      standing={current && !failed ? 'current' : behind}
      onToggle={setOpen}
    />
  )
}
