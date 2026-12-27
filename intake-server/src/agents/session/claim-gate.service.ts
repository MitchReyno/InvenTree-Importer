import type { PoolClient } from 'pg'
import { matchGate } from '#/processing/match/gate.service.ts'
import type { StageHolds } from '#/processing/field-questions.service.ts'
import type { decodeSessionInput } from '#/processing/session-input.ts'
import { lotRetired } from '#/processing/stable-identity.service.ts'
import type { PinCheck } from './group/group-turn.service.ts'

/** What stops a claimed session's turn from starting. */
export type ClaimBlock = 'match' | 'identity'

/** What the claim does with a queued session past its group's lot checks. */
export type ClaimGate =
  | { kind: 'run' }
  /** Settled for good: a retired lot's session, or a first turn whose identity broke. */
  | { kind: 'cancel' }
  /** Waits, queued and without a slot; `repaired` says the pin check made a basis stale. */
  | { kind: 'wait'; block: ClaimBlock; repaired: boolean }

export interface ClaimSubject {
  manifest: ReturnType<typeof decodeSessionInput>
  /** A lot group's session, whose lots `claimGroupLots` checks instead. */
  grouped: boolean
  turnCount: bigint
  attemptId: string
  jobId: string
}

/**
 * The claim's prerequisites, as the runner checks them before a turn and session reads check them
 * to say whether a turn would start. The runner passes the pin check that repairs a broken basis;
 * a read passes one that only looks (`lookAtPin`).
 */
export async function claimGate(
  client: PoolClient,
  subject: ClaimSubject,
  pinCheck: PinCheck,
  holds?: StageHolds,
): Promise<ClaimGate> {
  const { manifest, grouped, turnCount } = subject
  // A lot group's lots are checked by `claimGroupLots`, and the lead has no lot or pinned identity.
  if (grouped || !('match' in manifest) || manifest.subject_id === null) {
    return { kind: 'run' }
  }
  // A lot session never starts or resumes for a lot Review retired: its lot never returns.
  if (await lotRetired(client, manifest.subject_id)) {
    return { kind: 'cancel' }
  }
  // A first turn starts only while the identity it was pinned to is still current.
  if (turnCount === 0n && !(await pinCheck(client, manifest.pinned_proposal_ids)).current) {
    return { kind: 'cancel' }
  }
  // It starts or resumes only while Match allows it under the outcome it was sealed with;
  // otherwise it waits, queued and without a slot, for Match to settle.
  const gate = await matchGate(
    client,
    manifest.subject_id,
    manifest.stage,
    manifest.match,
    { attemptId: subject.attemptId, lineageId: subject.jobId },
    holds,
  )
  if (!gate.allowed) {
    return { kind: 'wait', block: 'match', repaired: false }
  }
  // A session that has run resumes only while its identity is current; otherwise it waits,
  // queued and without a slot, until the lead's next identity supersedes it.
  if (turnCount > 0n) {
    const pin = await pinCheck(client, manifest.pinned_proposal_ids)
    if (!pin.current) {
      return { kind: 'wait', block: 'identity', repaired: pin.repaired }
    }
  }
  return { kind: 'run' }
}
