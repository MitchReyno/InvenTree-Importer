import { finishedIn, leaveGroup } from '#/processing/lot-work.service.ts'
import type { PoolClient } from 'pg'
import type { ProcessingInputV7Dto } from '@invimport/contracts'
import { matchGate } from '#/processing/match/gate.service.ts'
import type { StageHolds } from '#/processing/field-questions.service.ts'
import {
  claimPinnedIdentity,
  lotRetired,
  pinnedIdentityCurrent,
} from '#/processing/stable-identity.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { attemptMembers, type LotGroup } from '#/processing/lot-groups.service.ts'
import {
  anyCurrentMember,
  memberOpenQuestion,
  memberJobsForUpdate,
  inputManifests,
} from '#/processing/reads.service.ts'
import { setReadyJobWaiting } from '#/processing/writes.service.ts'
import { LotMember } from '#/processing/model.ts'

type LotInput = Extract<ProcessingInputV7Dto, { subject_id: string }>

/** An active lot of a group's attempt with the input sealed for it. */
export interface MemberWork extends LotMember {
  manifest: LotInput
}

/** The attempt's active lots, each with its own sealed input. */
export async function memberWork(client: PoolClient, attemptId: string): Promise<MemberWork[]> {
  const members = await attemptMembers(client, attemptId)
  if (!members.length) {
    return []
  }
  const inputs = await inputManifests(
    client,
    members.map((member) => member.inputId),
  )
  const byId = new Map(inputs.rows.map((row) => [row.id, row]))
  return members.map((member) => {
    const input = byId.get(member.inputId)!
    return {
      ...member,
      manifest: decodeSessionInput(input.manifest_bytes, input.manifest_digest) as LotInput,
    }
  })
}

/** Why one lot of a group can't run now: Match's gate, or a pinned identity no longer current. */
export type MemberBlock = 'match' | 'identity'

/**
 * What stops one lot of the group running now, or null when nothing does: its gate must allow its
 * sealed or acknowledged mode (or a current `match` item is waiting to end its wait), and once the
 * session has run, its pinned identity must still be current. This only reads; session reads call
 * it to say why a lot's message waits.
 */
export async function memberBlock(
  client: PoolClient,
  attemptId: string,
  member: MemberWork,
  { started, holds }: { started: boolean; holds?: StageHolds },
): Promise<MemberBlock | null> {
  const gate = await matchGate(
    client,
    member.lotId,
    member.manifest.stage,
    member.manifest.match,
    { attemptId, lineageId: member.jobId },
    holds,
  )
  if (!gate.allowed) {
    return 'match'
  }
  if (started && !(await pinnedIdentityCurrent(client, member.manifest.pinned_proposal_ids))) {
    return 'identity'
  }
  return null
}

/** Whether Match lets one lot of the group run now (`memberBlock`). */
export async function memberRunnable(
  client: PoolClient,
  attemptId: string,
  member: MemberWork,
  options: { started: boolean; holds?: StageHolds },
) {
  return (await memberBlock(client, attemptId, member, options)) === null
}

/** A pinned identity check: the claim's repairs a broken basis, a read's only looks. */
export type PinCheck = (
  client: PoolClient,
  pinned: readonly string[],
) => Promise<{ current: boolean; repaired: boolean }>

/** The read-only pin check, for session reads. */
export const lookAtPin: PinCheck = async (client, pinned) => ({
  current: await pinnedIdentityCurrent(client, pinned),
  repaired: false,
})

/**
 * What a group's claim does with one lot: a lot Review retired leaves it cancelled; before the
 * first turn, a lot whose pinned identity is no longer current leaves it released; after it, that
 * lot waits; otherwise it runs if Match lets it (`memberBlock`, before a turn).
 */
export async function memberClaim(
  client: PoolClient,
  attemptId: string,
  member: MemberWork,
  turnCount: bigint,
  pinCheck: PinCheck,
  holds?: StageHolds,
): Promise<{
  outcome: 'retired' | 'released' | 'waits' | 'runnable'
  /** What the lot waits for, with `waits`. */
  block?: MemberBlock
  repaired: boolean
}> {
  if (await lotRetired(client, member.lotId)) {
    return { outcome: 'retired', repaired: false }
  }
  const pin = await pinCheck(client, member.manifest.pinned_proposal_ids)
  if (!pin.current) {
    return turnCount === 0n
      ? { outcome: 'released', repaired: pin.repaired }
      : { outcome: 'waits', block: 'identity', repaired: pin.repaired }
  }
  const block = await memberBlock(client, attemptId, member, { started: false, holds })
  return block
    ? { outcome: 'waits', block, repaired: pin.repaired }
    : { outcome: 'runnable', repaired: pin.repaired }
}

/**
 * The claim's per-lot checks for a group (`memberClaim`): a retired lot leaves it cancelled, and a
 * lot whose identity broke before its first turn leaves it released, as a one-lot session would be
 * cancelled, and waits for Match to queue it again after the next identity. The session runs while
 * any lot is runnable, waits while all its lots wait, and is cancelled once it holds none.
 * `changed` is whether it changed Processing state: a pin repaired or a lot gone from the group.
 */
export async function claimGroupLots(client: PoolClient, group: LotGroup, turnCount: bigint) {
  let changed = false
  let runnable = 0
  for (const member of await memberWork(client, group.attemptId)) {
    const claim = await memberClaim(client, group.attemptId, member, turnCount, claimPinnedIdentity)
    changed ||= claim.repaired
    if (claim.outcome === 'retired') {
      await leaveGroup(client, group, member.jobId, 'cancelled')
      changed = true
      continue
    }
    if (claim.outcome === 'released') {
      await leaveGroup(client, group, member.jobId, 'released')
      changed = true
      continue
    }
    if (claim.outcome === 'runnable') {
      runnable += 1
    }
  }
  const remaining = await attemptMembers(client, group.attemptId)
  if (!remaining.length) {
    return { state: 'cancelled', changed } as const
  }
  return { state: runnable > 0 ? 'run' : 'waiting', changed } as const
}

/** Whether any active lot of the group has an open question. */
export async function groupOpenQuestions(client: PoolClient, attemptId: string) {
  const rows = await memberOpenQuestion(client, attemptId)
  return (rows.rowCount ?? 0) > 0
}

/** Whether the group's attempt still holds a lot whose job names it as current. */
export async function groupLive(client: PoolClient, attemptId: string) {
  const rows = await anyCurrentMember(client, attemptId)
  return (rows.rowCount ?? 0) > 0
}

/**
 * Locks every lot job of a group's attempt, in id order, before the attempt: a tool call for one
 * lot locks its job and then the attempt, so settling the group never holds the attempt while
 * waiting for a lot's job.
 */
export async function lockGroupJobs(client: PoolClient, attemptId: string) {
  await memberJobsForUpdate(client, attemptId)
}

/** The group ended its turn, but a held lot with no current output still waits for Match. */
export async function retainHeldLotWaits(client: PoolClient, attemptId: string) {
  for (const member of await memberWork(client, attemptId)) {
    if (
      (await memberRunnable(client, attemptId, member, { started: true })) ||
      (await finishedIn(client, attemptId, member.lotId))
    ) {
      continue
    }
    await setReadyJobWaiting(client, member.jobId, attemptId)
  }
}
