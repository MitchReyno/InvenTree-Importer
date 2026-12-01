import { leaveGroup } from '#/processing/lot-work.ts'
import type { PoolClient } from 'pg'
import type { ProcessingInputV7Dto } from '@invimport/contracts'
import { groupItemsPending } from './lot-delivery.ts'
import { matchGate } from '#/processing/match/gate.ts'
import { claimPinnedIdentity, lotRetired } from '#/processing/stable-identity.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { attemptMembers, type LotGroup, type LotMember } from '#/processing/lot-groups.ts'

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
  const inputs = await client.query<{
    id: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
  }>(
    `SELECT id, manifest_bytes, manifest_digest FROM public.processing_input WHERE id = ANY($1::uuid[])`,
    [members.map((member) => member.inputId)],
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

/**
 * Whether Match lets one lot of the group run now: its gate allows its sealed or acknowledged
 * mode (or a current `match` item is waiting to end its wait), and once the session has run, its
 * pinned identity is still current. A read, apart from the identity repair a claim may write.
 */
export async function memberRunnable(
  client: PoolClient,
  attemptId: string,
  member: MemberWork,
  { started, repair = false }: { started: boolean; repair?: boolean },
) {
  const gate = await matchGate(
    client,
    member.lotId,
    member.manifest.stage,
    member.manifest.match,
    member.manifest.schema_version,
    { attemptId, lineageId: member.jobId },
  )
  if (!gate.allowed) {
    return false
  }
  if (started && repair) {
    return (await claimPinnedIdentity(client, member.manifest.pinned_proposal_ids)).current
  }
  return true
}

/**
 * The claim's per-lot checks for a group: a lot Review retired leaves it cancelled; before its first
 * turn, a lot whose pinned identity is no longer current leaves it released, as a one-lot session
 * would be cancelled, and waits for the next identity to requeue it. The session runs while any lot
 * is runnable, waits while all its lots wait, and is cancelled once it holds none.
 */
export async function claimGroupLots(
  client: PoolClient,
  group: LotGroup,
  turnCount: bigint,
): Promise<'cancelled' | 'waiting' | 'run'> {
  let runnable = 0
  for (const member of await memberWork(client, group.attemptId)) {
    if (await lotRetired(client, member.lotId)) {
      await leaveGroup(client, group, member.jobId, 'cancelled')
      continue
    }
    if (
      turnCount === 0n &&
      !(await claimPinnedIdentity(client, member.manifest.pinned_proposal_ids)).current
    ) {
      await leaveGroup(client, group, member.jobId, 'released')
      continue
    }
    if (
      await memberRunnable(client, group.attemptId, member, {
        started: turnCount > 0n,
        repair: true,
      })
    ) {
      runnable += 1
    }
  }
  const remaining = await attemptMembers(client, group.attemptId)
  if (!remaining.length) {
    return 'cancelled'
  }
  // A group's own items (a lot leaving, a hold) are delivered even while every lot waits.
  return runnable > 0 || (await groupItemsPending(client, group)) ? 'run' : 'waiting'
}

/**
 * The lineages a group's turn reads, in delivery order: the group's own items first (a lot that
 * left, a hold), then each runnable lot's own lineage in membership order. A held lot's items wait.
 */
/** Pending items a group's session is woken for: its own, and its runnable lots'. */
/** Whether any active lot of the group has an open question. */
export async function groupOpenQuestions(client: PoolClient, attemptId: string) {
  const rows = await client.query(
    `SELECT 1 FROM public.processing_question q
     JOIN public.processing_attempt_lot m ON m.attempt_id=q.attempt_id AND m.job_id=q.job_id
     WHERE q.attempt_id=$1 AND m.state='active' AND q.state='open' LIMIT 1`,
    [attemptId],
  )
  return (rows.rowCount ?? 0) > 0
}

/** Whether the group's attempt still holds a lot whose job names it as current. */
export async function groupLive(client: PoolClient, attemptId: string) {
  const rows = await client.query(
    `SELECT 1 FROM public.processing_attempt_lot m
     JOIN public.processing_job j ON j.id=m.job_id AND j.current_attempt_id=m.attempt_id
     WHERE m.attempt_id=$1 AND m.state='active' LIMIT 1`,
    [attemptId],
  )
  return (rows.rowCount ?? 0) > 0
}

/**
 * What a group's turn has handed the provider, by lineage. Each delivery gets a turn-local number
 * the driver reports back as accepted; each lineage is acknowledged only through the prefix of its
 * items the provider accepted, so a declined item leaves it and every later item of its lot pending.
 */
/**
 * The next item a group's turn hands the provider: the group's own items first, then each runnable
 * lot's in sequence, each named by its lot. Given under the batch's share lock, as one-lot turns are.
 */
/**
 * Locks every lot job of a group's attempt, in id order, before the attempt: a tool call for one
 * lot locks its job and then the attempt, so settling the group never holds the attempt while
 * waiting for a lot's job.
 */
export async function lockGroupJobs(client: PoolClient, attemptId: string) {
  await client.query(
    `SELECT 1 FROM public.processing_job WHERE id IN (
       SELECT job_id FROM public.processing_attempt_lot WHERE attempt_id=$1)
     ORDER BY id FOR UPDATE`,
    [attemptId],
  )
}

/** Whether the group's own lineage has an item its session hasn't acknowledged. */
