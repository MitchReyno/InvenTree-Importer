import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { ProcessingInputV7Dto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { deliverablePayload, pendingSessionInbox, releaseInboxItems } from '#/agents/tools/inbox.ts'
import { instructNewSession } from '#/agents/instructions.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { matchGate } from '#/processing/match/gate.ts'
import { claimPinnedIdentity, lotRetired } from '#/processing/stable-identity.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import {
  attemptMembers,
  endGroupMembership,
  lotGroupOf,
  type LotGroup,
  type LotMember,
} from '#/processing/lot-groups.ts'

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
      await leave(client, group, member, 'cancelled')
      continue
    }
    if (
      turnCount === 0n &&
      !(await claimPinnedIdentity(client, member.manifest.pinned_proposal_ids)).current
    ) {
      await leave(client, group, member, 'released')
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

/** One lot leaves the group for good: its membership ends and its job is no longer worked on. */
async function leave(
  client: PoolClient,
  group: LotGroup,
  member: LotMember,
  why: 'cancelled' | 'released',
) {
  await endGroupMembership(client, group, member.jobId, why)
  await client.query(
    `UPDATE public.processing_job SET state='superseded', revision=revision+1
     WHERE id=$1 AND current_attempt_id=$2`,
    [member.jobId, group.attemptId],
  )
}

/**
 * The lineages a group's turn reads, in delivery order: the group's own items first (a lot that
 * left, a hold), then each runnable lot's own lineage in membership order. A held lot's items wait.
 */
export async function deliveryLineages(client: PoolClient, group: LotGroup, started: boolean) {
  const lineages = [group.lineageId]
  for (const member of await memberWork(client, group.attemptId)) {
    if (await memberRunnable(client, group.attemptId, member, { started })) {
      lineages.push(member.jobId)
    }
  }
  return lineages
}

/** Pending items a group's session is woken for: its own, and its runnable lots'. */
export async function groupPendingInbox(client: PoolClient, group: LotGroup, started = true) {
  let pending = 0
  for (const lineageId of await deliveryLineages(client, group, started)) {
    pending += await pendingSessionInbox(client, lineageId)
  }
  return pending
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
 * After a group's session failed (Mitch's decision, 2026-11-30): a lot it finished (a current
 * output of its stage published by this attempt) keeps it and is Done; each other lot is requeued
 * unclaimed once, unless its previous group failed too, when it stays Failed until Start fresh.
 * Bounded, so a session that keeps failing never starts new billable sessions without end.
 */
export async function settleFailedGroup(
  client: PoolClient,
  config: ProcessingConfig,
  attemptId: string,
) {
  // A group of one runs on its lot's own lineage, which tells no group.
  const group: LotGroup = (await lotGroupOf(client, attemptId)) ?? {
    attemptId,
    lineageId: attemptId,
    stage: 'research',
    lotsPerSession: 1,
  }
  for (const member of await attemptMembers(client, group.attemptId)) {
    const finished = await client.query(
      `SELECT 1 FROM public.processing_proposal p
       JOIN public.processing_message msg ON msg.id=p.message_id
       WHERE p.attempt_id=$1
         AND convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id'=$2::text
         AND convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version' = ANY($3::text[])
         AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
         -- Published under the lot's Match outcome and identity now: one from an earlier outcome
         -- doesn't finish the lot.
         AND EXISTS (SELECT 1 FROM public.processing_proposal_match pm
                     JOIN public.processing_match m ON m.lot_id=pm.lot_id
                     WHERE pm.proposal_id=p.id AND pm.outcome_revision=m.outcome_revision
                       AND pm.identity_revision=m.identity_revision)
       LIMIT 1`,
      [group.attemptId, member.lotId, ['research/1', 'images/1']],
    )
    if (finished.rowCount) {
      await endGroupMembership(client, group, member.jobId, 'finished', { tell: false })
      await client.query(
        `UPDATE public.processing_job SET state='ready', revision=revision+1
         WHERE id=$1 AND current_attempt_id=$2`,
        [member.jobId, group.attemptId],
      )
      continue
    }
    const failedBefore = await client.query(
      `SELECT 1 FROM public.processing_attempt_lot m
       WHERE m.job_id=$1 AND m.attempt_id<>$2 AND m.state='failed'
         AND m.joined_at = (SELECT max(x.joined_at) FROM public.processing_attempt_lot x
                            WHERE x.job_id=$1 AND x.attempt_id<>$2)`,
      [member.jobId, group.attemptId],
    )
    await endGroupMembership(client, group, member.jobId, 'failed', { tell: false })
    if (failedBefore.rowCount) {
      await client.query(
        `UPDATE public.processing_job SET state='failed', revision=revision+1
         WHERE id=$1 AND current_attempt_id=$2 AND state<>'failed'`,
        [member.jobId, group.attemptId],
      )
      continue
    }
    const batch = await client.query<{ batch_id: string }>(
      `UPDATE public.processing_job SET current_attempt_id=NULL, state='unclaimed',
         unclaimed_since=now(), revision=revision+1
       WHERE id=$1 AND current_attempt_id=$2 RETURNING batch_id`,
      [member.jobId, group.attemptId],
    )
    if (batch.rows[0]) {
      await instructNewSession(client, config, batch.rows[0].batch_id, member.jobId, randomUUID())
    }
  }
}

/**
 * What a group's turn has handed the provider, by lineage. Each delivery gets a turn-local number
 * the driver reports back as accepted; each lineage is acknowledged only through the prefix of its
 * items the provider accepted, so a declined item leaves it and every later item of its lot pending.
 */
export class GroupDeliveries {
  #next = 0n
  readonly #byNumber = new Map<bigint, { lineageId: string; seq: bigint }>()
  readonly #given = new Map<string, bigint[]>()
  readonly #accepted = new Set<bigint>()

  /** The last sequence given on a lineage this turn, if any. */
  lastGiven(lineageId: string) {
    return this.#given.get(lineageId)?.at(-1)
  }

  give(lineageId: string, seq: bigint) {
    this.#next += 1n
    this.#byNumber.set(this.#next, { lineageId, seq })
    this.#given.set(lineageId, [...(this.#given.get(lineageId) ?? []), seq])
    return this.#next
  }

  accept(number: bigint) {
    const given = this.#byNumber.get(number)
    if (given) {
      this.#accepted.add(number)
    }
  }

  /** Each lineage's acknowledgement point: its accepted prefix of what this turn gave. */
  acknowledged() {
    const accepted = new Map<string, Set<bigint>>()
    for (const number of this.#accepted) {
      const given = this.#byNumber.get(number)!
      accepted.set(given.lineageId, (accepted.get(given.lineageId) ?? new Set()).add(given.seq))
    }
    const points: [string, bigint][] = []
    for (const [lineageId, seqs] of this.#given) {
      let upTo: bigint | undefined
      for (const seq of seqs) {
        if (!accepted.get(lineageId)?.has(seq)) {
          break
        }
        upTo = seq
      }
      if (upTo !== undefined) {
        points.push([lineageId, upTo])
      }
    }
    return points
  }
}

/**
 * The next item a group's turn hands the provider: the group's own items first, then each runnable
 * lot's in sequence, each named by its lot. Given under the batch's share lock, as one-lot turns are.
 */
export async function nextGroupDelivery(pool: Pool, group: LotGroup, deliveries: GroupDeliveries) {
  return transaction(pool, async (client) => {
    await client.query(
      `SELECT 1 FROM public.capture_batch b JOIN public.agent_session_lineage l ON l.batch_id=b.id
       WHERE l.id=$1 FOR SHARE OF b`,
      [group.lineageId],
    )
    for (const lineageId of await deliveryLineages(client, group, true)) {
      const cursor = await client.query<{ acked_seq: string }>(
        'SELECT acked_seq FROM public.agent_session_cursor WHERE session_lineage_id=$1',
        [lineageId],
      )
      const after = deliveries.lastGiven(lineageId) ?? BigInt(cursor.rows[0]?.acked_seq ?? '0')
      const rows = await client.query<{ id: string; seq: string; kind: string; payload: unknown }>(
        `SELECT i.id, i.seq::text AS seq, i.kind, i.payload FROM public.agent_session_inbox i
         WHERE i.session_lineage_id=$1 AND i.seq > $2::bigint
           AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox_withdrawal w WHERE w.item_id=i.id)
         ORDER BY i.seq LIMIT 1`,
        [lineageId, after.toString()],
      )
      const row = rows.rows[0]
      if (!row) {
        continue
      }
      await releaseInboxItems(client, [row.id])
      const payload = await deliverablePayload(client, row.kind, row.payload)
      const lot = lineageId === group.lineageId ? '' : `, lot ${await lotOfJob(client, lineageId)}`
      const number = deliveries.give(lineageId, BigInt(row.seq))
      return {
        text: `Inbox item ${row.id} (sequence ${row.seq}${lot}, ${row.kind}): ${JSON.stringify(payload)}`,
        seq: number,
      }
    }
    return undefined
  })
}

async function lotOfJob(client: PoolClient, jobId: string) {
  const rows = await client.query<{ subject_id: string }>(
    'SELECT subject_id FROM public.processing_job WHERE id=$1',
    [jobId],
  )
  return rows.rows[0]?.subject_id ?? jobId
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

/** Whether the group's own lineage has an item its session hasn't acknowledged. */
export async function groupItemsPending(client: PoolClient, group: LotGroup) {
  return (await pendingSessionInbox(client, group.lineageId)) > 0
}
