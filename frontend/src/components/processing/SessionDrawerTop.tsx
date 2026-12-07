import type { ProcessingJobDto, SessionHistoryDto } from '@invimport/contracts'
import { processingStepFor, sessionPageHref } from '#/navigation/batch-route'
import { groupLots, sessionSubject, shownLots } from '#/processing/source'
import type { ProcessingClient } from '#/processing/types'
import { useNewestHistory } from '#/processing/useSessionHistory'
import { SessionDrawerHeader } from './SessionDrawerHeader'

type Props = {
  batchId: string
  job: ProcessingJobDto
  read: NonNullable<ProcessingClient['history']>
  subjectLabel: (id: string | null) => string
  paused?: boolean
}

/** The drawer's session: the job's attempt as its history lists it, or its newest there. */
function drawerAttempt(session: SessionHistoryDto['session'], job: ProcessingJobDto) {
  return (
    session.attempts.find((attempt) => attempt.id === job.attempt_id) ??
    session.attempts.find((attempt) => attempt.id === session.current_attempt_id)
  )
}

/**
 * The drawer's header, right under its title and above its questions. It shares the drawer's
 * newest-history query, so it reads nothing more; until that read lands it shows nothing.
 */
export function SessionDrawerTop({ batchId, job, read, subjectLabel, paused }: Props) {
  const history = useNewestHistory(read, batchId, job.id)
  if (!history.data) {
    return null
  }
  const { session } = history.data
  return (
    <SessionDrawerHeader
      session={session}
      fullSession={sessionPageHref(batchId, processingStepFor(job.stage), job.id)}
      lots={shownLots(groupLots(drawerAttempt(session, job), subjectLabel))}
      paused={paused}
    />
  )
}

/** What the drawer's title names after its step: the lot, or how many lots its group serves. */
export function SessionDrawerSubject({ batchId, job, read, subjectLabel }: Omit<Props, 'paused'>) {
  const history = useNewestHistory(read, batchId, job.id)
  const own = subjectLabel(job.subject_id)
  const attempt = history.data && drawerAttempt(history.data.session, job)

  return sessionSubject(groupLots(attempt, subjectLabel), own)
}
