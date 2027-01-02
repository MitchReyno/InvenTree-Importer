import { useRef, useState, type SyntheticEvent } from 'react'
import styled from 'styled-components'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { SessionHistoryBriefDto, SessionHistoryBriefRefDto } from '@invimport/contracts'
import { EventTime } from '#/components/ui'
import { useRetainedPollInterval, useServerScope } from '#/context'
import { briefRefSummary, briefSummaryId } from '#/processing/brief-view'
import { freshReads } from '#/queries/fresh-reads'
import { serverQueryKey, type ServerScope } from '#/queries/scope'
import { readFailed, useReadStanding } from '#/queries/standing'
import { useRecoveryInterval } from '#/queries/useFreshRead'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'
import { BriefBody } from './BriefBody'
import type { HistoryContext } from '#/components/processing/history/HistoryLink'
import { HistoryText, HistoryTime } from '#/components/processing/history-row-styles'

export type BriefLoader = (
  batchId: string,
  jobId: string,
  attemptId: string,
) => Promise<SessionHistoryBriefDto>

let openings = 0

function nextOpening() {
  openings += 1

  return openings
}

/**
 * Keyed by the server scope, as private reads are, but outside its prefix, so reads of the scope
 * leave a brief alone: only a change to the batch's media reads it again (`live-relevance.ts`).
 */
function briefQueryKey(
  scope: ServerScope,
  batchId: string,
  jobId: string,
  attemptId: string,
  opening: number,
) {
  const [, ...identity] = serverQueryKey(scope)
  return ['session-brief', ...identity, batchId, jobId, attemptId, opening] as const
}

/**
 * The brief an attempt started from, as the first item after its divider. Collapsed, it
 * summarises the brief from the counts it was sealed with, which the history page carries;
 * its entries are read only when the operator opens it, and read again each time they do. An open
 * brief is read again when the batch's media changes, since evidence may have been removed from it.
 */
export function BriefCard({
  reference,
  context,
  load,
  label,
}: {
  reference: SessionHistoryBriefRefDto
  context: HistoryContext
  load: BriefLoader
  /** The lot whose brief this is, where the session's others are beside it. */
  label?: string
}) {
  const scope = useServerScope()
  const pollInterval = useRetainedPollInterval()
  const queryClient = useQueryClient()
  const { batchId, jobId } = context
  const id = label === undefined ? reference.attempt_id : `${reference.attempt_id}:${jobId}`
  const summaryId = briefSummaryId(id)
  const [open, setOpen] = useState(false)
  // Each opening reads under a key of its own, on any page, so a read from an earlier opening,
  // settled or still in flight, never shows: evidence removed meanwhile can't come back from it.
  const [opening, setOpening] = useState(0)
  // Set while the operator's retry is in flight, so its button stays where their focus is.
  const [retrying, setRetrying] = useState(false)
  const retryButton = useRef<HTMLButtonElement>(null)
  const queryKey = briefQueryKey(scope, batchId, jobId, reference.attempt_id, opening)
  const recovery = useRecoveryInterval(queryKey, open, pollInterval)
  const query = useQuery({
    queryKey,
    queryFn: freshReads(queryClient).track<SessionHistoryBriefDto>(queryKey, () =>
      load(batchId, jobId, reference.attempt_id),
    ),
    enabled: open,
    // One never read yet waits for the operator's own retry, whose button would otherwise flicker.
    refetchInterval: ({ state }) => open && (state.data ? recovery : pollInterval),
  })
  const standing = useReadStanding(queryKey)

  function toggled(event: SyntheticEvent<HTMLDetailsElement>) {
    const opened = event.currentTarget.open
    if (opened) {
      setOpening(nextOpening())
    }
    setOpen(opened)
  }

  async function retry() {
    setRetrying(true)
    const result = await query.refetch()
    // The button goes once the brief is read; focus follows only if the operator is still on it.
    const stillOnRetry = document.activeElement === retryButton.current
    setRetrying(false)
    if (result.isSuccess && !readFailed(queryClient, queryKey) && stillOnRetry) {
      document.getElementById(summaryId)?.focus()
    }
  }

  return (
    <BriefDisclosure id={`brief:${id}`} aria-labelledby={summaryId} onToggle={toggled}>
      <summary id={summaryId}>
        <HistoryText>{briefRefSummary(reference, label)}</HistoryText>
        <HistoryTime>
          <EventTime at={reference.at} />
        </HistoryTime>
      </summary>
      {open && (
        <BriefBody
          brief={query.data}
          standing={standing}
          failed={query.isError}
          retrying={retrying}
          retry={() => void retry()}
          retryButton={retryButton}
        />
      )}
    </BriefDisclosure>
  )
}

export const BriefDisclosure = styled.details`
  min-width: 0;
  border: 1px solid ${color.lineStrong};
  border-radius: ${radius.card};
  background: ${color.surface};
  overflow-wrap: anywhere;
  > summary {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: ${space[1]} ${space[3]};
    padding: ${space[3]} ${space[4]};
    cursor: pointer;
    font-weight: ${typeVar.bodyStrong.weight};
  }
  /* The flex summary drops the native marker, so the card draws its own. */
  > summary::before {
    content: '▸';
    color: ${color.muted};
  }
  &[open] > summary::before {
    content: '▾';
  }
`
