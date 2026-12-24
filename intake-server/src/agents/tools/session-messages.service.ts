import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import {
  MAX_ANSWER_SUMMARY_BYTES,
  validate,
  type RetainedSessionProposalDto,
  type SessionAskArgsV2Dto,
} from '@invimport/contracts'
import { sealed, FIGURE_PROJECTION_BYTES, RESULT_PROJECTION_BYTES } from '#/processing/model.ts'
import { MAX_JOB_RESULTS, SESSION_RESULT_BUDGET_BYTES } from '#/processing/limits.ts'
import type { SessionPrincipal } from './capability.service.ts'
import { refuse, ToolRefusal } from './refusal.ts'
import {
  batchResultBytes,
  attemptLastSequence,
  attemptProposalCount,
  jobQuestionCount,
  jobQuestionForUpdate,
} from '#/processing/reads.service.ts'
import { jobFlagCount } from '#/processing/flags/lot-flags.service.ts'
import { addSessionMessage, setSessionLastSequence } from '#/processing/writes.service.ts'
import type { LockedCapture } from './session-tool-context.ts'

/** Proposals are read per attempt, questions and flags per job; each limit uses the same scope. */
function publishedCount(
  client: PoolClient,
  principal: SessionPrincipal,
  label: 'proposals' | 'questions' | 'flags',
) {
  if (label === 'flags') {
    return jobFlagCount(client, principal.jobId)
  }
  return label === 'proposals'
    ? attemptProposalCount(client, principal.attemptId)
    : jobQuestionCount(client, principal.jobId)
}

export async function requireRoom(
  client: PoolClient,
  principal: SessionPrincipal,
  label: 'proposals' | 'questions' | 'flags',
  newBytes: number,
  figures = 0,
) {
  const rows = await publishedCount(client, principal, label)
  if (rows[0].count >= MAX_JOB_RESULTS) {
    refuse(
      'capacity_reached',
      `This session has published its limit of ${MAX_JOB_RESULTS} ${label}.`,
    )
  }
  // The whole batch snapshot has a byte budget too; retained results keep within their share.
  // Retained bytes plus a per-item allowance for the projection around each result (IDs,
  // digests, states), so many small results cannot overflow the snapshot either.
  const retained = await batchResultBytes(client, principal.batchId)
  // Each question also keeps room for its answer's summary in the read.
  const allowance =
    RESULT_PROJECTION_BYTES +
    (label === 'questions' ? MAX_ANSWER_SUMMARY_BYTES : 0) +
    figures * FIGURE_PROJECTION_BYTES
  const projected = BigInt(retained.rows[0].bytes) + BigInt(newBytes + allowance)
  if (projected > BigInt(SESSION_RESULT_BUDGET_BYTES)) {
    refuse('capacity_reached', 'This batch has reached the size limit for retained results.')
  }
}

/**
 * The question an ask replaces must be this session's, unanswered and not replaced already. It is
 * locked here, after the job and attempt, so its state can't change before it closes.
 */
export async function requireReplaceable(
  client: PoolClient,
  principal: SessionPrincipal,
  questionId: string,
  /** The `/7` lot the replacing ask is about, and what the replaced one was about. */
  subjects?: { asked: string | null; replaced: string | null },
) {
  const rows = await jobQuestionForUpdate(client, questionId, principal.jobId)
  const found = rows.rows[0]
  // A `/7` replacement skips the duplicate check, so what it replaces must be open: asked by this
  // attempt, not by one a restart or Start fresh superseded.
  const stageInput = principal.manifest.schema_version === 'bench-intake-input/7'
  let reason: string | null = null
  if (!found) {
    reason = 'Name an earlier question of this session.'
  } else if (found.state === 'answered') {
    reason = 'That question is already answered; ask a new question instead.'
  } else if (found.replaced) {
    reason = 'That question was already replaced.'
  } else if (stageInput && (found.state !== 'open' || found.attempt_id !== principal.attemptId)) {
    reason = 'That question is no longer open; ask without replaces.'
  } else if (stageInput && subjects && subjects.asked !== subjects.replaced) {
    reason = 'That question is about another lot; replace only a question about this one.'
  }
  if (reason) {
    throw new ToolRefusal('validation_failed', reason, [
      { path: '/replaces', rule: 'schema', reason },
    ])
  }
}

/** `processing_message.envelope_bytes` holds at most this many bytes (migration 0006). */
const MAX_SESSION_ENVELOPE_BYTES = 32_768

interface SealedSessionEnvelope {
  sequence: bigint
  bytes: Buffer
  digest: Buffer
}

/**
 * Seals a session proposal or question as its attempt's next authenticated message, like runner
 * envelopes, and refuses one too large to store. Callers seal before any capacity check, so an
 * oversized result is always a correctable `validation_failed`.
 */
export async function sealSessionEnvelope(
  client: PoolClient,
  principal: SessionPrincipal,
  kind: 'proposal' | 'question',
  payload: RetainedSessionProposalDto | SessionAskArgsV2Dto,
): Promise<SealedSessionEnvelope> {
  // withSession holds the capture, job, attempt and session locks, so the sequence is stable.
  const attempts = await attemptLastSequence(client, principal.attemptId)
  const sequence = attempts[0].lastSequence + 1n
  const envelope = sealed({
    schema_version: 'bench-intake-session/1',
    job_id: principal.jobId,
    attempt_id: principal.attemptId,
    command_id: principal.commandId,
    input_sha256: principal.inputDigest.toString('hex'),
    sequence: sequence.toString(),
    kind,
    payload,
  })
  // Field limits can't bound the sealed bytes: escaped or multibyte text, or many long web page
  // URLs, can still overrun the stored envelope's limit.
  if (envelope.bytes.length > MAX_SESSION_ENVELOPE_BYTES) {
    refuse(
      'validation_failed',
      `This ${kind} is ${envelope.bytes.length} bytes once sealed, over the ${MAX_SESSION_ENVELOPE_BYTES}-byte limit. Shorten its text or cite fewer sources.`,
    )
  }
  validate('SessionEnvelope', JSON.parse(envelope.bytes.toString('utf8')))
  return { sequence, bytes: envelope.bytes, digest: envelope.digest }
}

/** Stores a sealed envelope as the attempt's next message. */
export async function retainSessionMessage(
  client: PoolClient,
  capture: LockedCapture,
  principal: SessionPrincipal,
  envelope: SealedSessionEnvelope,
) {
  const messageId = randomUUID()
  await addSessionMessage(client, {
    id: messageId,
    attemptId: principal.attemptId,
    sequence: envelope.sequence,
    envelopeBytes: envelope.bytes,
    envelopeDigest: envelope.digest,
    disposition: 'accepted',
  })
  await setSessionLastSequence(client, envelope.sequence, principal.attemptId)
  return { messageId, streamId: capture.streamId }
}
