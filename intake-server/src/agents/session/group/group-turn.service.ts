import { finishedIn, leaveGroup } from '#/processing/lot-work.service.ts'
import type { PoolClient } from 'pg'
import type { ProcessingInputV7Dto } from '@invimport/contracts'
import { matchGate } from '#/processing/match/gate.service.ts'
import type { StageHolds } from '#/processing/field-questions.service.ts'
import { lotMayRun, type LotSessionWork } from '#/processing/match/modes.service.ts'
import { lotRetired, repairLotIdentity } from '#/processing/stable-identity.service.ts'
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

/** Why one lot of a group can't run now: Match's gate, or its identity (`lotMayRun`). */
export type MemberBlock = 'match' | 'identity'

/** The lot's work, as `lotMayRun` reads it. */
export function lotSessionWork(attemptId: string, member: MemberWork): LotSessionWork {
  return {
    lotId: member.lotId,
    attemptId,
    lineageId: member.jobId,
    sealed: member.manifest.match,
  }
}

/**
 * What stops one lot of the group running now, or null when nothing does: Match's gate must allow
 * its sealed or acknowledged mode (or a current `match` item is waiting to end its wait), and its
 * identity must let it run. This only reads; session reads call it to say why a lot's message waits.
 */
export async function memberBlock(
  client: PoolClient,
  attemptId: string,
  member: MemberWork,
  { holds }: { holds?: StageHolds } = {},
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
  return (await lotMayRun(client, lotSessionWork(attemptId, member))) ? null : 'identity'
}

/** Whether one lot of the group can run now (`memberBlock`). */
export async function memberRunnable(
  client: PoolClient,
  attemptId: string,
  member: MemberWork,
  options: { holds?: StageHolds } = {},
) {
  return (await memberBlock(client, attemptId, member, options)) === null
}

/** Repairs a lot's identity whose basis broke (`repairLotIdentity`), as only a claim does. */
export type IdentityRepair = (client: PoolClient, lotId: string) => Promise<boolean>

/**
 * What a group's claim does with one lot: a lot Review retired leaves it cancelled; one that can't
 * run waits (`memberBlock`), before the first turn as after it. A read passes no `repair`.
 */
export async function memberClaim(
  client: PoolClient,
  attemptId: string,
  member: MemberWork,
  { repair, holds }: { repair?: IdentityRepair; holds?: StageHolds } = {},
): Promise<{
  outcome: 'retired' | 'waits' | 'runnable'
  /** What the lot waits for, with `waits`. */
  block?: MemberBlock
  repaired: boolean
}> {
  if (await lotRetired(client, member.lotId)) {
    return { outcome: 'retired', repaired: false }
  }
  const repaired = (await repair?.(client, member.lotId)) ?? false
  const block = await memberBlock(client, attemptId, member, { holds })
  return block ? { outcome: 'waits', block, repaired } : { outcome: 'runnable', repaired }
}

/**
 * The claim's per-lot checks for a group (`memberClaim`): a retired lot leaves it cancelled. The
 * session runs while any lot is runnable, waits while all its lots wait, and is cancelled once it
 * holds none. `changed` is whether it changed Processing state: an identity repaired or a lot gone
 * from the group.
 */
export async function claimGroupLots(client: PoolClient, group: LotGroup) {
  let changed = false
  let runnable = 0
  for (const member of await memberWork(client, group.attemptId)) {
    const claim = await memberClaim(client, group.attemptId, member, { repair: repairLotIdentity })
    changed ||= claim.repaired
    if (claim.outcome === 'retired') {
      await leaveGroup(client, group, member.jobId, 'cancelled')
      changed = true
    } else if (claim.outcome === 'runnable') {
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
      (await memberRunnable(client, attemptId, member)) ||
      (await finishedIn(client, attemptId, member.lotId))
    ) {
      continue
    }
    await setReadyJobWaiting(client, member.jobId, attemptId)
  }
}
