import type { SessionHistoryAttemptDto, SessionHistoryEntryDto } from '@invimport/contracts'
import { shownUnder, type ConversationFilter } from './session-history'

/** Where a waiting session's question is when its card isn't on screen. */
export type WaitingQuestion =
  { kind: 'hidden'; entryId: string } | { kind: 'elsewhere'; questionId: string | undefined }

/**
 * Where to find the question a session waits on, or null when its card shows or none is left to
 * answer. `open` is every lot's open questions of the session by Processing, or undefined before a
 * verified read, when the loaded entries alone say which are open. A history that can't be read
 * has no entries.
 */
export function waitingQuestion(
  attempt: Pick<SessionHistoryAttemptDto, 'state'>,
  entries: readonly SessionHistoryEntryDto[],
  filter: ConversationFilter,
  open: readonly string[] | undefined,
): WaitingQuestion | null {
  if (attempt.state !== 'waiting_for_user' || open?.length === 0) {
    return null
  }
  const loaded = entries.filter(
    ({ details }) =>
      details.kind === 'question' &&
      (open ? open.includes(details.question_id) : details.state === 'open'),
  )
  if (loaded.length === 0) {
    return { kind: 'elsewhere', questionId: open?.[0] }
  }

  const onScreen = loaded.some((entry) =>
    shownUnder({ kind: 'entry', id: entry.id, summary: entry.summary, entry }, filter),
  )
  return onScreen ? null : { kind: 'hidden', entryId: loaded[0].id }
}
