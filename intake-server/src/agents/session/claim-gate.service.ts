import type { PoolClient } from 'pg'
import { matchGate } from '#/processing/match/gate.service.ts'
import type { StageHolds } from '#/processing/field-questions.service.ts'
import type { decodeSessionInput } from '#/processing/session-input.ts'
import { lotRetired } from '#/processing/stable-identity.service.ts'
import { lotMayRun } from '#/processing/match/modes.service.ts'
import type { IdentityRepair } from './group/group-turn.service.ts'

/** What stops a claimed session's turn from starting. */
export type ClaimBlock = 'match' | 'identity'

/** What the claim does with a queued session past its group's lot checks. */
export type ClaimGate =
  | { kind: 'run' }
  /** Settled for good: a retired lot's session. */
  | { kind: 'cancel' }
  /** Waits, queued and without a slot; `repaired` says a broken identity was made stale. */
  | { kind: 'wait'; block: ClaimBlock; repaired: boolean }

export interface ClaimSubject {
  manifest: ReturnType<typeof decodeSessionInput>
  /** A lot group's session, whose lots `claimGroupLots` checks instead. */
  grouped: boolean
  attemptId: string
  jobId: string
}

/**
 * The claim's prerequisites, as the runner checks them before a turn and session reads check them
 * to say whether a turn would start. The runner passes the repair of a broken identity; a read
 * passes none.
 */
export async function claimGate(
  client: PoolClient,
  subject: ClaimSubject,
  { repair, holds }: { repair?: IdentityRepair; holds?: StageHolds } = {},
): Promise<ClaimGate> {
  const { manifest, grouped } = subject
  // A lot group's lots are checked by `claimGroupLots`, and the lead has no lot.
  if (grouped || !('match' in manifest) || manifest.subject_id === null) {
    return { kind: 'run' }
  }
  // A lot session never starts or resumes for a lot Review retired: its lot never returns.
  if (await lotRetired(client, manifest.subject_id)) {
    return { kind: 'cancel' }
  }
  const lotId = manifest.subject_id
  const repaired = (await repair?.(client, lotId)) ?? false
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
    return { kind: 'wait', block: 'match', repaired }
  }
  // It waits, queued and without a slot, until the lot's identity lets it run.
  const runs = await lotMayRun(client, {
    lotId,
    attemptId: subject.attemptId,
    lineageId: subject.jobId,
    sealed: manifest.match,
  })
  return runs ? { kind: 'run' } : { kind: 'wait', block: 'identity', repaired }
}
