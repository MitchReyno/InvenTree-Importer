import { finishedIn, leaveGroup } from '#/processing/lot-work.ts'
import type { PoolClient } from 'pg'
import type { ProcessingInputV7Dto } from '@invimport/contracts'
import { matchGate } from '#/processing/match/gate.ts'
import {
  claimPinnedIdentity,
  lotRetired,
  pinnedIdentityCurrent,
} from '#/processing/stable-identity.ts'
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
 * pinned identity is still current. This eligibility check only reads.
 */
export async function memberRunnable(
  client: PoolClient,
  attemptId: string,
  member: MemberWork,
  { started }: { started: boolean },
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
  return !started || pinnedIdentityCurrent(client, member.manifest.pinned_proposal_ids)
}

/**
 * The claim's per-lot checks for a group: a lot Review retired leaves it cancelled; before its first
 * turn, a lot whose pinned identity is no longer current leaves it released, as a one-lot session
 * would be cancelled, and waits for the next identity to requeue it. The session runs while any lot
 * is runnable, waits while all its lots wait, and is cancelled once it holds none. `changed` is
 * whether it changed Processing state: a pin repaired or a lot gone from the group.
 */
export async function claimGroupLots(client: PoolClient, group: LotGroup, turnCount: bigint) {
  let changed = false
  let runnable = 0
  for (const member of await memberWork(client, group.attemptId)) {
    if (await lotRetired(client, member.lotId)) {
      await leaveGroup(client, group, member.jobId, 'cancelled')
      changed = true
      continue
    }
    const pin = await claimPinnedIdentity(client, member.manifest.pinned_proposal_ids)
    changed ||= pin.repaired
    if (!pin.current) {
      if (turnCount === 0n) {
        await leaveGroup(client, group, member.jobId, 'released')
        changed = true
      }
      continue
    }
    if (await memberRunnable(client, group.attemptId, member, { started: false })) {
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

/** The group ended its turn, but a held lot with no current output still waits for Match. */
export async function retainHeldLotWaits(client: PoolClient, attemptId: string) {
  for (const member of await memberWork(client, attemptId)) {
    if (
      (await memberRunnable(client, attemptId, member, { started: true })) ||
      (await finishedIn(client, attemptId, member.lotId))
    ) {
      continue
    }
    await client.query(
      `UPDATE public.processing_job SET state='waiting_for_user'
       WHERE id=$1 AND current_attempt_id=$2 AND state='ready'`,
      [member.jobId, attemptId],
    )
  }
}
