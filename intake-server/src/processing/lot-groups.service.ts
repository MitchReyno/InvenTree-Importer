import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { RevisionChangeDto } from '@invimport/contracts'
import { notifyRevision } from './currentness.service.ts'
import {
  selectLotGroups,
  selectLineageGroupAttempt,
  selectHoldingGroupAttempt,
  selectLineageBatchRevision,
} from './lot-groups.repository.ts'
import { selectAttemptMembers } from './attempts/attempts.repository.ts'
import { countActivePeers, updateMembershipEnded } from './attempts/attempt-lots.repository.ts'
import { updateMemberOpenQuestions } from './questions/questions.repository.ts'
import { selectLotSuccessorJobs } from './jobs/lot-jobs.repository.ts'
import { LotGroupStage, LotMember, MembershipEnd } from './model.ts'

/** Attempt states in which an attempt can still hold its lots. */
export const LIVE_ATTEMPT_STATES = [
  'queued',
  'running',
  'waiting_for_user',
  'waiting_for_login',
  'waiting_for_capacity',
  'interrupted',
] as const

export interface LotGroup {
  attemptId: string
  lineageId: string
  stage: LotGroupStage
  lotsPerSession: number
}

/** The group an attempt runs, or undefined for every other attempt. */
export async function lotGroupOf(client: Pool | PoolClient, attemptId: string) {
  return (await lotGroupsOf(client, [attemptId])).get(attemptId)
}

/** The group each of these attempts runs, by attempt; none for the rest. */
export async function lotGroupsOf(client: Pool | PoolClient, attemptIds: readonly string[]) {
  const { rows } = await selectLotGroups(client, attemptIds)
  return new Map<string, LotGroup>(
    rows.map((row) => [
      row.attempt_id,
      {
        attemptId: row.attempt_id,
        lineageId: row.lineage_id,
        stage: row.stage,
        lotsPerSession: row.lots_per_session,
      },
    ]),
  )
}

/** The group whose session lineage this is, or undefined for a job's own lineage. */
export async function lotGroupOfLineage(client: PoolClient, lineageId: string) {
  const rows = await selectLineageGroupAttempt(client, lineageId)
  const attemptId = rows.rows[0]?.attempt_id
  return attemptId ? lotGroupOf(client, attemptId) : undefined
}

/** An attempt's lots in the order they joined, the anchor first; only active ones by default. */
export async function attemptMembers(
  client: PoolClient,
  attemptId: string,
  { all = false }: { all?: boolean } = {},
): Promise<LotMember[]> {
  const rows = await selectAttemptMembers(client, attemptId, all)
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
  const rows = await selectHoldingGroupAttempt(client, jobId)
  const attemptId = rows.rows[0]?.attempt_id
  return attemptId ? lotGroupOf(client, attemptId) : undefined
}

/** The session lineage that carries a lot job's work now: its group's, or its own. */
export async function sessionLineageFor(client: PoolClient, jobId: string) {
  return (await groupHolding(client, jobId))?.lineageId ?? jobId
}

/** How many other lots the attempt still holds. */
async function activePeers(client: PoolClient, attemptId: string, jobId: string) {
  const rows = await countActivePeers(client, attemptId, jobId)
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
  const ended = await updateMembershipEnded(client, group.attemptId, jobId, why)
  await updateMemberOpenQuestions(client, jobId, group.attemptId, 'superseded')
  const peers = await activePeers(client, group.attemptId, jobId)
  const lotId = ended.rows[0]?.lot_id
  if (lotId && peers > 0 && tell) {
    await tellGroup(client, group, lotId, why === 'failed' ? 'cancelled' : why)
  }
  return { peers: peers > 0, ended: Boolean(lotId) }
}

/**
 * Tells a group that one of its lots left it. A group item on the group's own lineage, not the
 * lot's, so it stays deliverable there once the lot's own items, except chat naming this session,
 * move on with it.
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
          ? 'The lot left this session: it was started afresh in another session, or now has a different Part. Publish nothing more for it.'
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
  const revision = await selectLineageBatchRevision(client, group.lineageId)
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
  const jobs = await selectLotSuccessorJobs(client, lotId)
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
