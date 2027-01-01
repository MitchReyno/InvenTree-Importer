import {
  START_FRESH_REFUSAL_TEXT,
  continuationAdvice,
  continuationStepWords,
  continuationWaitWords,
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
    continuation.waits_for !== undefined ||
    STOPPED_ACTIONS.has(continuation.action) ||
    sessionState === 'interrupted'
  )
}

/** The server's advice for the continuation, naming the lot to message instead when known. */
export function continuationNote(
  continuation: SessionContinuationDto,
  lotLabel: (lotId: string) => string | undefined = () => undefined,
  /** Said in place of a Start fresh refusal the page can't stand by. */
  freshUnsettled?: string,
) {
  const via = continuation.lot?.via
  const viaLabel = via ? lotLabel(via.lot_id) : undefined
  return continuationAdvice(continuation, {
    ...(viaLabel && { viaLabel }),
    ...(freshUnsettled && { freshUnsettled }),
  })
}

/** A session a page keeps only as history: nothing it sends reaches it. */
export function continuationEnded(continuation: SessionContinuationDto | undefined) {
  return continuation?.action === 'replaced' || continuation?.action === 'history'
}

/**
 * When the asking session reads an answer that is still waiting, by how it continues now: every
 * step and gate still in front of it, in order. Without a continuation, as while no
 * session holds the lot, it says only that the answer hasn't been read yet.
 */
export function deliveryNote(continuation: SessionContinuationDto | undefined, stage: string) {
  if (!continuation) {
    return `${stage} hasn’t read it yet`
  }
  const { action, needs, lot } = continuation
  if (lot?.standing === 'departed') {
    return `${stage} doesn’t read it while this lot is out of the session`
  }
  const steps = continuationStepWords(needs)
  const gates = [
    ...(steps ? [`you ${steps}`] : []),
    // A held lot's own items wait for Match whichever lot the session reads now.
    ...(lot?.standing === 'held' ? ['Match clears this lot'] : []),
    ...(!lot && continuation.waits_for ? [continuationWaitWords(continuation.waits_for)] : []),
  ]
  const once = gates.length ? `${stage} reads it once ${gates.join(' and ')}` : undefined
  switch (action) {
    case 'running':
      return `waiting for ${stage} to read it`
    case 'message':
    case 'queued':
    case 'none':
      return once ?? `${stage} will read it when it resumes`
    case 'fresh': {
      if (continuation.fresh_refusal) {
        return `${stage} reads it in a fresh session, which can’t start yet: ${START_FRESH_REFUSAL_TEXT[continuation.fresh_refusal]}`
      }
      return steps
        ? `${stage} reads it once you ${steps}, then start a fresh session`
        : `${stage} reads it once a fresh session starts`
    }
    case 'replaced':
    case 'history':
      return `${stage} reads it in the lot’s next session`
  }
}
