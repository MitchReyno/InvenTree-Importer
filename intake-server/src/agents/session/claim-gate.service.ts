import type { PoolClient } from 'pg'
import { matchGate } from '#/processing/match/gate.service.ts'
import type { StageHolds } from '#/processing/field-questions.service.ts'
import type { decodeSessionInput } from '#/processing/session-input.ts'
import { lotRetired, successorsCurrent } from '#/processing/stable-identity.service.ts'
import type { PinCheck } from './group/group-turn.service.ts'

/** What stops a claimed session's turn from starting. */
export type ClaimBlock = 'match' | 'identity' | 'inventory'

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
  batchId: string
}

const LOT_INPUT = 'bench-intake-input/7'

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
  const lotStage = !grouped && manifest.schema_version === LOT_INPUT && manifest.subject_id !== null
  // A successor starts only while the identity it was pinned to is still current. Once it has
  // run, an earlier input's successor gets a revised identity as an inbox item and always
  // resumes; a `/7` one is checked again below.
  // A `/7` lot session never starts or resumes for a lot Review retired: its lot never returns.
  // TODO(#1043): an earlier input's session still runs for a retired lot.
  if (lotStage && (await lotRetired(client, manifest.subject_id!))) {
    return { kind: 'cancel' }
  }
  if (
    !grouped &&
    turnCount === 0n &&
    !(await pinCheck(client, manifest.pinned_proposal_ids)).current
  ) {
    return { kind: 'cancel' }
  }
  const researchOrImages = manifest.stage === 'research' || manifest.stage === 'images'
  // A `/7` lot stage starts or resumes only while Match allows it under the outcome it was
  // sealed with; otherwise it waits, queued and without a slot, for Match to settle.
  if (lotStage && researchOrImages) {
    const gate = await matchGate(
      client,
      manifest.subject_id!,
      manifest.stage as 'research' | 'images',
      'match' in manifest ? manifest.match : undefined,
      { attemptId: subject.attemptId, lineageId: subject.jobId },
      holds,
    )
    if (!gate.allowed) {
      return { kind: 'wait', block: 'match', repaired: false }
    }
  }
  // A `/7` successor that has run resumes only while its identity is current; otherwise it
  // waits, queued and without a slot, until the lead's next identity releases it.
  if (!grouped && turnCount > 0n && manifest.schema_version === LOT_INPUT && researchOrImages) {
    const pin = await pinCheck(client, manifest.pinned_proposal_ids)
    if (!pin.current) {
      return { kind: 'wait', block: 'identity', repaired: pin.repaired }
    }
  }
  // Inventory waits, queued and without a slot, until the lot's Research and Images are current.
  if (
    manifest.stage === 'inventory' &&
    manifest.subject_id &&
    !(await successorsCurrent(client, subject.batchId, manifest.subject_id))
  ) {
    return { kind: 'wait', block: 'inventory', repaired: false }
  }
  return { kind: 'run' }
}
