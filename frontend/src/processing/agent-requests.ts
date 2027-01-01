import type { ProcessingJobDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { isBoundaryBlock, type WriteGate } from '#/lifecycle/write-gate'
import {
  classifyFailure,
  failureMessage,
  leavesEarlierSendUnknown,
  refusedForAccess,
} from '#/operator/command-failure'
import type { ProcessingClient } from './types'

/** The session a message is for, and the lot or batch job it goes through. */
export interface AgentRecipient {
  jobId: string
  attemptId: string
}

/** The record an Ask was written about, and the Capture revision it was read at. */
export interface AskSource {
  recordKey: string
  captureRevision: string
}

/**
 * One message exactly as it was first sent. Every part is what its key names on the server, so a
 * retry repeats them all, whatever the page shows by then.
 */
export interface AgentRequest extends AgentRecipient {
  text: string
  key: string
  source?: AskSource
}

/** How a message about one record reaches the session of the step that proposed a field. */
export interface RecordAsk {
  /** The session a new message goes to; absent while no session of that step would read it. */
  recipient?: AgentRecipient
  /** The record as shown, which a new message names. */
  source: AskSource
  /** Whether the reads that chose the session and record are still current, asked at the press. */
  readyNow: () => boolean
  send: (request: AgentRequest, receiptOnly: boolean) => Promise<unknown>
}

/** Whether a request still goes where the page would send a new one. */
export function sameRecipient(request: AgentRecipient, recipient: AgentRecipient | undefined) {
  return request.jobId === recipient?.jobId && request.attemptId === recipient.attemptId
}

/** Whether a request names the record and revision the page shows now. */
export function sameSource(request: AgentRequest, source: AskSource) {
  return (
    request.source?.recordKey === source.recordKey &&
    request.source.captureRevision === source.captureRevision
  )
}

/** The session a job's message goes to, while the job's current one still takes messages. */
export function recipientOf(
  job: Pick<ProcessingJobDto, 'id' | 'attempt_id' | 'session_state'> | null | undefined,
): AgentRecipient | undefined {
  const ended =
    !job?.session_state || job.session_state === 'cancelled' || job.session_state === 'cancelling'

  return ended || !job.attempt_id ? undefined : { jobId: job.id, attemptId: job.attempt_id }
}

/**
 * The keys of messages a receipt lookup didn't find. The first request can still be on its way, so
 * the same message sent again keeps its key, and the server takes only one of them.
 */
let notFound = new Map<string, string>()

/** After a restore those keys may name messages it brought back. A lookup still out keeps the old map. */
export function forgetNotFound() {
  notFound = new Map()
}

const sameMessage = ({ jobId, attemptId, text, source }: Omit<AgentRequest, 'key'>) =>
  JSON.stringify([jobId, attemptId, text, source])

/** The key to keep a new message under, chosen once: its retries repeat it. */
export function keyFor(message: Omit<AgentRequest, 'key'>) {
  return notFound.get(sameMessage(message)) ?? crypto.randomUUID()
}

/**
 * Sends a request. `receiptOnly` asks only whether it arrived: the page can't say its session still
 * takes messages, so nothing may be queued by asking.
 */
export async function sendRequest(
  chat: NonNullable<ProcessingClient['chat']>,
  batchId: string,
  { jobId, attemptId, text, key, source }: AgentRequest,
  receiptOnly: boolean,
) {
  const message = sameMessage({ jobId, attemptId, text, source })
  const known = notFound
  const input = { idempotency_key: key, text, attempt_id: attemptId }
  try {
    const receipt = await chat(batchId, jobId, input, key, {
      ...(receiptOnly ? { receipt_only: 'true' as const } : {}),
      ...(source ? { record_key: source.recordKey, capture_revision: source.captureRevision } : {}),
    })
    known.delete(message)
    return receipt
  } catch (error) {
    if (error instanceof IntakeRequestError && error.code === 'message_not_committed') {
      known.set(message, key)
    }
    throw error
  }
}

/** What each refusal means for the message. Every one of them queued nothing. */
const NOT_SENT: Record<string, string> = {
  session_not_reading: 'It wasn’t sent: that session isn’t reading these messages now.',
  batch_archived: 'It wasn’t sent: this batch is archived.',
  // TODO(#1799): a first request still on its way can be queued beside an edited one.
  message_not_committed: 'The server has no record of it. Send it again if you still want it.',
  ask_source_changed: 'It wasn’t sent: this record has changed since. Check it, then send again.',
}

/** What an access refusal means for a request already sent: nothing is known of the first send. */
const ACCESS_RETRY =
  'The last try didn’t get through, because Bench Intake couldn’t confirm your access. Retry once you’re signed in.'

/**
 * How a send ended. `refused` queued nothing, so its text may be edited and sent as a new message;
 * `unconfirmed` may have, so only the same request may be sent again.
 */
export type SendResult<Receipt> =
  | { outcome: 'saved'; receipt: Receipt }
  | { outcome: 'refused'; problem: string }
  | { outcome: 'unconfirmed'; problem?: string }

/** Sends once and says how it ended; `sentBefore` for a retry of a request that went unconfirmed. */
export async function attemptSend<Receipt>(
  send: () => Promise<Receipt>,
  { sentBefore, gate }: { sentBefore: boolean; gate: WriteGate | undefined },
): Promise<SendResult<Receipt>> {
  const generation = gate?.generation()

  // A reply decoded after the history changed describes the earlier one.
  const crossed = () =>
    gate !== undefined && (gate.generation() !== generation || isBoundaryBlock(gate.blocked()))

  try {
    const receipt = await send()
    return crossed() ? { outcome: 'unconfirmed' } : { outcome: 'saved', receipt }
  } catch (error) {
    const failure = classifyFailure(error)
    const unknown = failure.kind === 'uncertain' || failure.kind === 'boundary'
    const answered = error instanceof IntakeRequestError
    if (unknown || (answered && crossed()) || (sentBefore && leavesEarlierSendUnknown(error))) {
      return {
        outcome: 'unconfirmed',
        ...(refusedForAccess(error) ? { problem: ACCESS_RETRY } : {}),
      }
    }
    const problem = (failure.code && NOT_SENT[failure.code]) ?? failureMessage(failure)
    return { outcome: 'refused', problem }
  }
}
