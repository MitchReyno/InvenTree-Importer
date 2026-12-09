import {
  continuationAdvice,
  continuationStepWords,
  type SessionContinuationDto,
  type SessionStateDto,
} from '@invimport/contracts'

/** Actions a page explains unprompted: the session won't go on by itself or by a plain message. */
const STOPPED_ACTIONS: ReadonlySet<SessionContinuationDto['action']> = new Set([
  'fresh',
  'replaced',
  'history',
  'none',
])

/**
 * Whether a page says how the session continues without being asked: a step stands in the way,
 * the lot can't message it, it has stopped, or it was interrupted. A session working or waiting
 * for an answer needs no advice.
 */
export function continuationNeedsSaying(
  continuation: SessionContinuationDto | undefined,
  sessionState: SessionStateDto | null | undefined,
): continuation is SessionContinuationDto {
  if (!continuation) {
    return false
  }
  return (
    continuation.needs.length > 0 ||
    continuation.lot !== undefined ||
    STOPPED_ACTIONS.has(continuation.action) ||
    sessionState === 'interrupted'
  )
}

/** The server's advice for the continuation, naming the lot to message instead when known. */
export function continuationNote(
  continuation: SessionContinuationDto,
  lotLabel: (lotId: string) => string | undefined = () => undefined,
) {
  const via = continuation.lot?.via
  const viaLabel = via ? lotLabel(via.lot_id) : undefined
  return continuationAdvice(continuation, viaLabel ? { viaLabel } : {})
}

/** A session a page keeps only as history: nothing it sends reaches it. */
export function continuationEnded(continuation: SessionContinuationDto | undefined) {
  return continuation?.action === 'replaced' || continuation?.action === 'history'
}

/**
 * When the asking session reads an answer that is still waiting, by how it continues now. Without
 * a continuation (an older server), it says only that the session reads it when it resumes.
 */
export function deliveryNote(continuation: SessionContinuationDto | undefined, stage: string) {
  if (!continuation) {
    return `${stage} will read it when it resumes`
  }
  const { action, needs, lot } = continuation
  if (lot) {
    return lot.standing === 'held'
      ? `${stage} reads it once Match clears this lot`
      : `${stage} doesn’t read it while this lot is out of the session`
  }
  const steps = continuationStepWords(needs)
  switch (action) {
    case 'running':
      return `waiting for ${stage} to read it`
    case 'message':
    case 'queued':
      return steps ? `${stage} reads it once you ${steps}` : `${stage} will read it when it resumes`
    case 'fresh':
      return steps
        ? `${stage} reads it once you ${steps}, then start a fresh session`
        : `${stage} reads it once a fresh session starts`
    case 'replaced':
    case 'history':
      return `${stage} reads it in the lot’s next session`
    case 'none':
      return `${stage} will read it when it resumes`
  }
}
