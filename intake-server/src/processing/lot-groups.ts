import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { RevisionChangeDto } from '@invimport/contracts'
import { notifyRevision } from './currentness.ts'

/** The stages whose `/7` sessions serve a lot group. */
export const LOT_GROUP_STAGES = ['research', 'images'] as const
export type LotGroupStage = (typeof LOT_GROUP_STAGES)[number]

/** Attempt states in which an attempt can still hold its lots. */
export const LIVE_ATTEMPT_STATES = [
  'queued',
  'running',
  'waiting_for_user',
  'waiting_for_login',
  'waiting_for_capacity',
  'interrupted',
] as const

/** Why a lot's part in a group ended while the group goes on. */
export type MembershipEnd = 'released' | 'finished' | 'cancelled' | 'failed'

export interface LotGroup {
  attemptId: string
  lineageId: string
  stage: LotGroupStage
  lotsPerSession: number
}

export interface LotMember {
  jobId: string
  lotId: string
  inputId: string
  state: 'active' | MembershipEnd
}

/** The group an attempt runs, or undefined for every other attempt. */
export async function lotGroupOf(client: Pool | PoolClient, attemptId: string) {
  const rows = await client.query<{
    lineage_id: string
    stage: LotGroupStage
    lots_per_session: number
  }>(
    `SELECT lineage_id, stage, lots_per_session FROM public.processing_lot_group
     WHERE attempt_id=$1`,
    [attemptId],
  )
  const row = rows.rows[0]
  if (!row) {
    return undefined
  }
  return {
    attemptId,
    lineageId: row.lineage_id,
    stage: row.stage,
    lotsPerSession: row.lots_per_session,
  } satisfies LotGroup
}

/** The group whose session lineage this is, or undefined for a job's own lineage. */
export async function lotGroupOfLineage(client: PoolClient, lineageId: string) {
  const rows = await client.query<{ attempt_id: string }>(
    'SELECT attempt_id FROM public.processing_lot_group WHERE lineage_id=$1',
    [lineageId],
  )
  const attemptId = rows.rows[0]?.attempt_id
  return attemptId ? lotGroupOf(client, attemptId) : undefined
}

/** An attempt's lots in the order they joined, the anchor first; only active ones by default. */
export async function attemptMembers(
  client: PoolClient,
  attemptId: string,
  { all = false }: { all?: boolean } = {},
): Promise<LotMember[]> {
  const rows = await client.query<{
    job_id: string
    lot_id: string
    input_id: string
    state: LotMember['state']
  }>(
    `SELECT m.job_id, j.subject_id AS lot_id, m.input_id, m.state
     FROM public.processing_attempt_lot m
     JOIN public.processing_job j ON j.id=m.job_id
     JOIN public.processing_attempt a ON a.id=m.attempt_id
     WHERE m.attempt_id=$1 AND ($2 OR m.state='active')
     ORDER BY (m.job_id=a.job_id) DESC, m.joined_at, m.job_id`,
    [attemptId, all],
  )
  return rows.rows.map((row) => ({
    jobId: row.job_id,
    lotId: row.lot_id,
    inputId: row.input_id,
    state: row.state,
  }))
}

/**
 * The group holding a lot job now: the job's current attempt runs a group in which the job is an
 * active member. Undefined for a job whose session is its own, or that no session holds.
 */
export async function groupHolding(client: PoolClient, jobId: string) {
  const rows = await client.query<{ attempt_id: string }>(
    `SELECT g.attempt_id FROM public.processing_job j
     JOIN public.processing_lot_group g ON g.attempt_id=j.current_attempt_id
     JOIN public.processing_attempt_lot m ON m.attempt_id=g.attempt_id AND m.job_id=j.id
     WHERE j.id=$1 AND m.state='active'`,
    [jobId],
  )
  const attemptId = rows.rows[0]?.attempt_id
  return attemptId ? lotGroupOf(client, attemptId) : undefined
}

/** The session lineage that carries a lot job's work now: its group's, or its own. */
export async function sessionLineageFor(client: PoolClient, jobId: string) {
  return (await groupHolding(client, jobId))?.lineageId ?? jobId
}

/** How many other lots the attempt still holds. */
async function activePeers(client: PoolClient, attemptId: string, jobId: string) {
  const rows = await client.query<{ peers: number }>(
    `SELECT count(*)::int AS peers FROM public.processing_attempt_lot
     WHERE attempt_id=$1 AND job_id<>$2 AND state='active'`,
    [attemptId, jobId],
  )
  return rows.rows[0]?.peers ?? 0
}

/**
 * Ends one lot's part in its group's attempt: its membership closes with `why`, its open
 * questions are superseded, and the group is told on its own lineage, so the item stays there
 * after the lot leaves. The attempt goes on while another member is active; the caller supersedes
 * it otherwise. Returns whether peers remain.
 */
export async function endGroupMembership(
  client: PoolClient,
  group: LotGroup,
  jobId: string,
  why: MembershipEnd,
  { tell = true }: { tell?: boolean } = {},
) {
  const ended = await client.query<{ lot_id: string }>(
    `UPDATE public.processing_attempt_lot m SET state=$3, ended_at=now()
     FROM public.processing_job j
     WHERE m.attempt_id=$1 AND m.job_id=$2 AND m.state='active' AND j.id=m.job_id
     RETURNING j.subject_id AS lot_id`,
    [group.attemptId, jobId, why],
  )
  await client.query(
    `UPDATE public.processing_question SET state='superseded', revision=revision+1
     WHERE job_id=$1 AND attempt_id=$2 AND state='open'`,
    [jobId, group.attemptId],
  )
  const peers = await activePeers(client, group.attemptId, jobId)
  const lotId = ended.rows[0]?.lot_id
  if (lotId && peers > 0 && tell) {
    await tellGroup(client, group, lotId, why === 'failed' ? 'cancelled' : why)
  }
  return peers > 0
}

/**
 * Tells a group that one of its lots left it. A group item on the group's own lineage, not the
 * lot's, so it stays deliverable there once the lot's own items move on with it.
 */
async function tellGroup(
  client: PoolClient,
  group: LotGroup,
  lotId: string,
  why: Extract<RevisionChangeDto, { kind: 'lot_left' }>['why'],
) {
  await notifyGroup(client, group, `lot_left:${lotId}:${randomUUID()}`, {
    reason:
      why === 'finished'
        ? 'Match skips this stage for the lot: its work here is done. Publish nothing more for it.'
        : why === 'released'
          ? 'The lot left this session: its identity changed, or it was started afresh in another session. Publish nothing more for it.'
          : 'The operator cancelled this lot’s work. Publish nothing more for it.',
    changes: [{ kind: 'lot_left', lot_id: lotId, why }],
  })
}

/** A group item: a `revision/2` on the group's own lineage, from the app. */
export async function notifyGroup(
  client: PoolClient,
  group: Pick<LotGroup, 'lineageId'>,
  idempotencyKey: string,
  notice: { reason: string; changes: RevisionChangeDto[] },
) {
  const revision = await client.query<{ revision: string }>(
    `SELECT b.revision::text AS revision FROM public.agent_session_lineage l
     JOIN public.capture_batch b ON b.id=l.batch_id WHERE l.id=$1`,
    [group.lineageId],
  )
  await notifyRevision(
    client,
    group.lineageId,
    idempotencyKey,
    { fields: ['identity'], reason: notice.reason, changes: notice.changes },
    { origin: { by: 'app' }, briefRevision: revision.rows[0]?.revision ?? '1' },
  )
}

/**
 * Tells each lot group holding the lot that Match now holds it (`match_hold`), a group item ahead
 * of the lot's own: stop work on it at the end of the turn and go on with the others. It applies
 * no mode and leaves the lot's cursor where it is; the lot's `match` item ends the hold.
 */
export async function holdInGroups(client: PoolClient, lotId: string, questionId: string) {
  // An archived batch's sessions are told nothing, as for every other notice.
  const jobs = await client.query<{ id: string }>(
    `SELECT j.id FROM public.processing_job j JOIN public.capture_batch b ON b.id=j.batch_id
     WHERE j.subject_id=$1 AND j.stage IN ('research','images') AND NOT b.archived`,
    [lotId],
  )
  for (const job of jobs.rows) {
    const group = await groupHolding(client, job.id)
    if (!group) {
      continue
    }
    await notifyGroup(client, group, `match_hold:${lotId}:${questionId}`, {
      reason:
        'Match is asking the operator about this lot. Stop work on it at the end of this turn and keep working on your other lots; a match item gives its mode later.',
      changes: [{ kind: 'match_hold', lot_id: lotId }],
    })
  }
}
