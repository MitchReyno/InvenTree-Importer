import type { ProcessingJobDto } from '@invimport/contracts'

import { processingStepFor, sessionPageHref } from '#/navigation/batch-route'
import { drawerAttemptOf } from '#/processing/session-history'
import { groupLots, shownLots } from '#/processing/source'
import type { ProcessingClient } from '#/processing/types'
import { useNewestHistory } from '#/processing/useSessionHistory'

import { SessionDrawerHeader } from './SessionDrawerHeader'

export type SessionDrawerProps = {
  batchId: string
  job: ProcessingJobDto
  read: NonNullable<ProcessingClient['history']>
  subjectLabel: (id: string | null) => string
  paused?: boolean
  /** The session the drawer shows, as `SessionPanel` reads it. */
  attemptId?: string
}

/**
 * The drawer's header, right under its title and above its questions. It shares the drawer's
 * newest-history query, so it reads nothing more; until that read lands it shows nothing.
 */
export function SessionDrawerTop({
  batchId,
  job,
  read,
  subjectLabel,
  paused,
  attemptId,
}: SessionDrawerProps) {
  const history = useNewestHistory(read, batchId, job.id, attemptId)
  if (!history.data) {
    return null
  }
  const { session } = history.data
  return (
    <SessionDrawerHeader
      session={session}
      fullSession={sessionPageHref(
        batchId,
        processingStepFor(job.stage),
        job.id,
        attemptId ?? null,
      )}
      lots={shownLots(groupLots(drawerAttemptOf(session, job), subjectLabel))}
      paused={paused}
    />
  )
}
