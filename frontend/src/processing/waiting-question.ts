import type { ProcessingJobDto, SessionHistoryEntryDto } from '@invimport/contracts'
import { shownUnder, type ConversationFilter } from './session-history'
import type { ShownSession } from './shown-session'

/** Where a waiting session's question is when its card isn't on screen. */
export type WaitingQuestion =
  { kind: 'hidden'; entryId: string } | { kind: 'elsewhere'; questionId: string | undefined }

/**
 * Where to find the question a session waits on, or null when its card shows. Processing names
 * the open ones of its own lot; another lot's of a shared session is known only by its entry.
 */
export function waitingQuestion(
  { attempt }: ShownSession,
  entries: readonly SessionHistoryEntryDto[],
  filter: ConversationFilter,
  job: ProcessingJobDto | undefined,
): WaitingQuestion | null {
  if (attempt.state !== 'waiting_for_user') {
    return null
  }
  const open = (job?.questions ?? [])
    .filter((question) => question.state === 'open' && question.attempt_id === attempt.id)
    .map(({ id }) => id)
  const loaded = entries.filter(
    ({ details }) =>
      details.kind === 'question' &&
      details.state === 'open' &&
      (open.length === 0 || open.includes(details.question_id)),
  )
  if (loaded.length === 0) {
    return { kind: 'elsewhere', questionId: open[0] }
  }

  const onScreen = loaded.some((entry) =>
    shownUnder({ kind: 'entry', id: entry.id, summary: entry.summary, entry }, filter),
  )
  return onScreen ? null : { kind: 'hidden', entryId: loaded[0].id }
}
