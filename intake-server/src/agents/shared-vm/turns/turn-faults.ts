// What each side of a paired turn tells the other when it can't go on, so neither has to infer it
// from a closed connection: the guest's refusal of a turn or probe, and the coordinator's failed
// inbox read. The guest offers both in its greeting and the coordinator asks beside its command,
// so a peer of another version sends and gets exactly the frames it did before.
// Both are explanations. How a turn settles still takes the proof it always took.
import type { Duplex } from 'node:stream'
import type { SessionFailureCode } from '@invimport/contracts'
import {
  FRAME_FAILURES,
  frameFailure,
  NativeSessionError,
  VmWorkerLost,
} from '#/agents/failures/failure-model.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { RunnerFrameError, type FrameFault, type Frames } from '#/agents/shared-vm/frames.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { log } from '#/events/log.ts'
import { clock } from '#/time/clock.ts'
import { turnEndError, type TurnEnd } from './turn-end.ts'

/**
 * The version of these frames, in the guest's greeting and beside the coordinator's command or
 * probe. The guest strips it before hashing the command, as a recovery probe's command has none.
 */
export const TURN_FAULTS_FIELD = 'turn_faults'
export const TURN_FAULTS_VERSION = 1

/** Whether a greeting offers these frames, or a command or probe asks for them. */
export function speaksTurnFaults(field: unknown) {
  return field === TURN_FAULTS_VERSION
}

/** What the coordinator adds beside a command or probe: nothing, unless the guest offered it. */
export function askTurnFaults(offered: boolean) {
  return offered ? { [TURN_FAULTS_FIELD]: TURN_FAULTS_VERSION } : {}
}

/** Why the guest's own checks refuse a turn or a probe. */
type GuestRefusal =
  | 'invalid_probe'
  | 'invalid_turn'
  | 'invalid_manifest'
  | 'invalid_opening'
  | 'invalid_profile'
  | 'wrong_guest_route'
  | 'credential_mismatch'
  | 'runner_evidence_release_unsupported'
  | 'reap_proof_unavailable'
  | 'unconfirmed_worker_removal'
  | 'turn_outcome_missing'

/** Every code a refusal frame names; `unclassified` stands for any other error, or a newer code. */
type RefusalCode = GuestRefusal | FrameFault | 'worker_unconfirmed' | 'unclassified'

/** A turn or probe the guest's own checks refuse. */
export class GuestTurnRefusal extends IntakeError {
  constructor(
    readonly code: GuestRefusal,
    options?: ErrorOptions,
  ) {
    super(code, options)
  }
}

/** The failure code a session stores for each refusal; null for one that explains no turn. */
const REFUSAL_FAILURES: Record<RefusalCode, SessionFailureCode | null> = {
  invalid_probe: null,
  invalid_turn: 'agent_input_invalid',
  invalid_manifest: 'agent_input_invalid',
  invalid_opening: 'agent_input_invalid',
  invalid_profile: 'agent_input_invalid',
  wrong_guest_route: 'agent_input_invalid',
  credential_mismatch: 'agent_input_invalid',
  runner_evidence_release_unsupported: 'agent_input_invalid',
  reap_proof_unavailable: null,
  unconfirmed_worker_removal: null,
  turn_outcome_missing: null,
  ...FRAME_FAILURES,
  worker_unconfirmed: null,
  unclassified: null,
}

function refusalCode(value: unknown): RefusalCode {
  return typeof value === 'string' && Object.hasOwn(REFUSAL_FAILURES, value)
    ? (value as RefusalCode)
    : 'unclassified'
}

/** The one code the guest reports for an error: never its message, which may hold anything. */
export function refusalOf(error: unknown): RefusalCode {
  if (error instanceof GuestTurnRefusal || error instanceof RunnerFrameError) {
    return error.code
  }
  if (error instanceof ResearchReapPendingError) {
    // The tool worker sent a frame the supervisor couldn't take, or went without a result.
    const { cause } = error
    return cause instanceof RunnerFrameError && !cause.connectionLost
      ? cause.code
      : 'worker_unconfirmed'
  }
  return 'unclassified'
}

/** How long the guest waits for its refusal to be written before it closes the connection. */
const REFUSAL_SEND_MS = 1_000

/**
 * Tells the coordinator why this guest refuses, when the connection is still open. Best effort:
 * it never rejects, and a peer that has stopped reading holds the guest for the wait at most.
 */
export async function sendRefusal(socket: Duplex, frames: Frames, error: unknown) {
  if (socket.destroyed || !socket.writable) {
    return
  }

  let cancelTimer = () => {}

  const waited = new Promise<void>((resolve) => {
    cancelTimer = clock.after(REFUSAL_SEND_MS, resolve)
  })
  const sent = frames.send({ turn_refused: refusalOf(error) }).catch(() => undefined)
  await Promise.race([sent, waited])
  cancelTimer()
}

/** A turn or probe its guest refused, with the code the guest gave. */
export class GuestRefusedError extends IntakeError {
  readonly code = 'guest_turn_refused'

  constructor(readonly refusal: RefusalCode) {
    super('guest_turn_refused', { context: { refusal } })
  }
}

/** The refusal a guest's frame stands for, or undefined for any other frame. */
export function readRefusal(frame: Record<string, unknown>) {
  return 'turn_refused' in frame
    ? new GuestRefusedError(refusalCode(frame.turn_refused))
    : undefined
}

/** Ends a turn its guest refused; any other frame passes. */
export function throwRefusal(frame: Record<string, unknown>) {
  const refused = readRefusal(frame)
  if (refused) {
    throw refused
  }
}

/**
 * The same for a probe's answers. A refusal is logged when it changes, as each guest asked may
 * refuse alike until the probe's budget ends.
 */
export function probeRefusals(attemptId: string) {
  let last: string | undefined
  return (answer: Record<string, unknown>) => {
    const refused = readRefusal(answer)
    if (!refused) {
      return
    }
    if (refused.refusal !== last) {
      last = refused.refusal
      log.info({ event: 'vm_probe_refused', attempt_id: attemptId, refusal: refused.refusal })
    }
    throw refused
  }
}

/** The coordinator's reply to an inbox poll whose read failed; the guest's adapter ends the turn. */
export const INBOX_READ_FAILED = { inbox_read_failed: true }

/** The item an inbox reply gives, if any. Throws when the coordinator couldn't read the inbox. */
export function readInboxReply(reply: Record<string, unknown>) {
  if (reply.inbox_read_failed === true) {
    throw new NativeSessionError('agent_delivery_failed')
  }
  return typeof reply.text === 'string' && typeof reply.seq === 'string'
    ? { text: reply.text, seq: BigInt(reply.seq) }
    : undefined
}

/** What cut a dispatched turn short, as the code its session stores, or undefined without one. */
export function turnInterruption(error: unknown): NativeSessionError | undefined {
  if (error instanceof GuestRefusedError) {
    const code = REFUSAL_FAILURES[error.refusal]
    return code ? new NativeSessionError(code) : undefined
  }
  return frameFailure(error)
}

/**
 * How a turn whose guest is confirmed gone failed. Only a cause that names what the turn or its
 * guest did makes it the turn's own failure; a lost connection, or no named cause, does not.
 */
export function stoppedTurnFailure(error: unknown) {
  // The guest stopping is what lost its own connection, so that explains nothing.
  const guestGone = error instanceof RunnerFrameError && error.connectionLost
  const cause = guestGone ? undefined : turnInterruption(error)
  return cause && cause.code !== 'agent_vm_unavailable'
    ? new NativeSessionError('agent_process_failed', { cause })
    : new VmWorkerLost({ cause })
}

/**
 * A delivery failure the coordinator reported to the guest, as the adapter's result for it on a
 * host, so the session settles as a host one does. Any other end, a failure the provider or its
 * CLI reached first included, stands as the guest reported it.
 */
export function deliveryFailure(end: TurnEnd) {
  return end.outcome === 'agent_turn_failed' &&
    end.cause === 'agent_delivery_failed' &&
    !end.providerError
    ? new NativeSessionError('agent_delivery_failed')
    : undefined
}

/**
 * The coordinator's reads of one turn's inbox. A guest that `reportsFailure` is told of a failed
 * read and ends the turn itself; for any other, or once the turn is cancelled, the read rejects.
 */
export function turnInbox<Item>({
  attemptId,
  reportsFailure,
  signal,
  nextDelivery,
}: {
  attemptId: string
  reportsFailure: boolean
  signal: AbortSignal
  nextDelivery: () => Promise<Item>
}) {
  let readFailed = false
  return {
    async next() {
      try {
        return await nextDelivery()
      } catch (error) {
        if (!reportsFailure || signal.aborted) {
          throw error
        }
        readFailed = true
        log.warn({ event: 'vm_inbox_read_failed', attempt_id: attemptId, error })
        return 'read_failed' as const
      }
    },
    /** A turn end's error; a delivery failure counts only when this side reported the failed read. */
    endError(end: TurnEnd) {
      return (readFailed && deliveryFailure(end)) || turnEndError(end)
    },
  }
}

/**
 * Logs what cut a turn short when a probe then settled it, as only the log keeps it. An unsettled
 * turn is logged once by the runner instead.
 */
export function logSettledInterruption(attemptId: string, error: unknown) {
  log.warn({ event: 'vm_turn_interrupted', attempt_id: attemptId, error })
}
