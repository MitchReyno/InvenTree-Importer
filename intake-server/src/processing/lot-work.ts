import type { AgentSettingsDto, SealedMatchDto } from '@invimport/contracts'
import { effectiveMatch } from './match/modes.ts'
import { decodeSessionInput } from './session-input.ts'
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { instructNewSession, withdrawRetiredInstructions } from '#/agents/instructions.ts'
import { readAgentSettings, stepInstructionsFor } from '#/agents/settings.ts'
import type { ProcessingConfig } from './attempts.ts'
import { fail, type Stage } from './model.ts'
import { configuredInputVersion, stagePacks } from './stage-policy.ts'
import { supersedeJobAttempts } from './supersede.ts'
import {
  attemptMembers,
  endGroupMembership,
  lotGroupOf,
  type LotGroup,
  type MembershipEnd,
} from './lot-groups.ts'

/**
 * The state machine of a `/7` Research or Images lot job (Mitch's decision, 2026-12-01). Every
 * transition of a lot's work goes through here:
 *
 * - queue: the job waits `unclaimed`, with no attempt, under a new queue generation;
 * - claim: a group's attempt takes the entry the claim read, by its generation;
 * - release, finish, cancel, fail: the lot leaves the group holding it, which goes on with its
 *   other lots;
 * - end: an unclaimed entry ends (superseded, cancelled or failed) without ever running;
 * - requeue: a released or failed lot waits unclaimed again, under a new generation.
 *
 * A transition that names a generation applies only while the job still has it, so an effect
 * decided on one queue entry never changes a newer one.
 */

/** How a lot's unclaimed queue entry ends without running. */
export type UnclaimedEnd = 'superseded' | 'cancelled' | 'failed'

interface LotJob {
  id: string
  subject_id: string
  stage: Stage
}

/** Refuses a configuration that can't seal `/7` with its stage packs, which no claim would take. */
export function requireGroupClaims(config: ProcessingConfig) {
  const profileId = config.profileId
  if (
    !profileId ||
    configuredInputVersion(config) !== 'bench-intake-input/7' ||
    !(stagePacks as Record<string, unknown>)[profileId]
  ) {
    fail('unsupported_processing_profile', 422)
  }
}

/**
 * Where a queue entry's step instructions come from: the settings saved now (given, or read with
 * or without the row lock), or, for a failed group's automatic retry, the text the lot's failed
 * input sealed (`kept`, null for none).
 */
export type QueuedStepSource =
  { settings?: AgentSettingsDto; lockSettings?: boolean } | { kept: string | null }

/**
 * Queues a lot stage, or requeues it: whatever holds it leaves it (`why`), and it waits
 * unclaimed under the next queue generation, with the step's instructions as queued (`step`),
 * its next conversation's own copies of the saved instructions and none a retired group left
 * pending. Caller holds the job's row lock. Returns the new generation.
 */
export async function queueLotWork(
  client: PoolClient,
  config: ProcessingConfig,
  batchId: string,
  job: LotJob,
  {
    requeue,
    why = 'released',
    retryMatch,
    step = {},
  }: {
    requeue: boolean
    why?: MembershipEnd
    retryMatch?: SealedMatchDto
    step?: QueuedStepSource
  },
) {
  requireGroupClaims(config)
  const stepInstructions = await queuedStepInstructions(client, config, job.stage, step)
  let generation: string
  if (requeue) {
    await supersedeJobAttempts(client, job.id, why)
    const rows = await client.query<{ generation: string }>(
      `UPDATE public.processing_job SET current_attempt_id=NULL, state='unclaimed',
         unclaimed_since=now(), queue_generation=queue_generation+1, retry_match=$2,
         step_instructions=$3, revision=revision+1
       WHERE id=$1 RETURNING queue_generation::text AS generation`,
      [job.id, retryMatch ?? null, stepInstructions],
    )
    generation = rows.rows[0].generation
  } else {
    await client.query(
      `INSERT INTO public.processing_job(id,batch_id,subject_id,stage,current_attempt_id,state,
         unclaimed_since,queue_generation,step_instructions)
       VALUES($1,$2,$3,$4,NULL,'unclaimed',now(),1,$5)`,
      [job.id, batchId, job.subject_id, job.stage, stepInstructions],
    )
    generation = '1'
  }
  await instructNewSession(client, config, batchId, job.id, requeue ? randomUUID() : undefined)
  await withdrawRetiredInstructions(client, job.id)
  return generation
}

/**
 * The step text a queue entry keeps until its group seals it: the source's, or none under
 * `synthetic-session/1`, which seals none, so its lots still group as one.
 */
async function queuedStepInstructions(
  client: PoolClient,
  config: ProcessingConfig,
  stage: Stage,
  step: QueuedStepSource,
): Promise<string | null> {
  if (config.profileId === 'synthetic-session/1') {
    return null
  }
  if ('kept' in step) {
    return step.kept
  }
  const settings =
    step.settings ?? (await readAgentSettings(client, config, step.lockSettings ?? true))
  return stepInstructionsFor(settings, stage) ?? null
}

/**
 * Ends a lot job's unclaimed queue entry without it ever running: the entry with `generation`
 * when given, any unclaimed one otherwise. Returns whether it ended.
 */
export async function endUnclaimedLot(
  client: PoolClient,
  jobId: string,
  state: UnclaimedEnd,
  generation?: string,
) {
  const ended = await client.query(
    `UPDATE public.processing_job SET state=$2, unclaimed_since=NULL, revision=revision+1
     WHERE id=$1 AND state='unclaimed' AND ($3::bigint IS NULL OR queue_generation=$3::bigint)`,
    [jobId, state, generation ?? null],
  )
  return (ended.rowCount ?? 0) > 0
}

/** Ends every unclaimed entry of a lot's stages, as a regroup or a skipping outcome does. */
export async function endUnclaimedStages(
  client: PoolClient,
  lotId: string,
  stages: readonly string[],
  state: UnclaimedEnd,
) {
  const jobs = await client.query<{ id: string }>(
    `SELECT id FROM public.processing_job WHERE subject_id=$1 AND stage = ANY($2::text[])
       AND state='unclaimed'`,
    [lotId, [...stages]],
  )
  for (const job of jobs.rows) {
    await endUnclaimedLot(client, job.id, state)
  }
}

/**
 * Points the claimed entries at their group's attempt. Each must still be the entry the claim
 * read: a cancel or a requeue since then changed its generation, and the claim fails whole.
 */
export async function claimLotWork(
  client: PoolClient,
  attemptId: string,
  entries: readonly { jobId: string; generation: string }[],
) {
  for (const entry of entries) {
    const claimed = await client.query(
      `UPDATE public.processing_job SET current_attempt_id=$1, state='queued', unclaimed_since=NULL,
         revision=revision+1
       WHERE id=$2 AND state='unclaimed' AND queue_generation=$3::bigint`,
      [attemptId, entry.jobId, entry.generation],
    )
    if (claimed.rowCount !== 1) {
      throw new Error('lot_claim_entry_changed')
    }
  }
}

/**
 * A lot leaves the group holding it (`why`) while the group goes on: its membership ends, its
 * questions close, the group is told, and its job, which keeps naming the attempt for its
 * history, no longer follows the attempt's state. Returns whether other lots remain.
 */
export async function leaveGroup(
  client: PoolClient,
  group: LotGroup,
  jobId: string,
  why: MembershipEnd,
  jobState: 'superseded' | 'cancelled' | 'failed' | 'ready' = 'superseded',
  { tell = true }: { tell?: boolean } = {},
) {
  const { peers, ended } = await endGroupMembership(client, group, jobId, why, { tell })
  if (!ended) {
    return peers
  }
  await client.query(
    `UPDATE public.processing_job SET state=$3, revision=revision+1
     WHERE id=$1 AND current_attempt_id=$2 AND (state NOT IN ('superseded','cancelled','failed','ready')
       OR (state='failed' AND $3='ready'))`,
    [jobId, group.attemptId, jobState],
  )
  return peers
}

/**
 * Ends a lot's stage because Match skips it: whatever holds it lets it go as finished (a group
 * goes on with its other lots), and its job reads superseded rather than following an attempt
 * it has left.
 */
export async function finishLotWork(client: PoolClient, jobId: string) {
  await supersedeJobAttempts(client, jobId, 'finished')
  await client.query(
    `UPDATE public.processing_job j SET state='superseded', revision=j.revision+1
     FROM public.processing_lot_work w
     WHERE w.job_id=j.id AND j.id=$1 AND w.membership_state IS DISTINCT FROM 'active'
       AND j.state NOT IN ('superseded','cancelled','failed','ready','unclaimed')`,
    [jobId],
  )
}

/**
 * After a group's session failed (Mitch's decision, 2026-11-30): a lot it finished (a current
 * output of its stage published by this attempt, under the lot's Match outcome and identity
 * now) keeps it and is Done; each other lot is requeued once, unless its previous group failed
 * too, when it stays Failed until Start fresh. Bounded, so a session that keeps failing never
 * starts new billable sessions without end.
 */
export async function settleFailedGroup(
  client: PoolClient,
  config: ProcessingConfig,
  attemptId: string,
) {
  const group = await lotGroupOf(client, attemptId)
  if (!group) {
    return
  }
  for (const member of await attemptMembers(client, attemptId)) {
    if (await finishedIn(client, attemptId, member.lotId)) {
      await leaveGroup(client, group, member.jobId, 'finished', 'ready', { tell: false })
      continue
    }
    const failedBefore = await previousMembershipFailed(client, member.jobId, attemptId)
    await leaveGroup(client, group, member.jobId, 'failed', 'failed', { tell: false })
    if (failedBefore) {
      continue
    }
    const job = await client.query<{
      batch_id: string
      subject_id: string
      stage: Stage
      manifest_bytes: Buffer
      manifest_digest: Buffer
    }>(
      `SELECT j.batch_id,j.subject_id,j.stage,i.manifest_bytes,i.manifest_digest
       FROM public.processing_job j JOIN public.processing_input i ON i.id=$3
       WHERE j.id=$1 AND j.current_attempt_id=$2 FOR UPDATE OF j`,
      [member.jobId, attemptId, member.inputId],
    )
    const row = job.rows[0]
    if (row) {
      const input = decodeSessionInput(row.manifest_bytes, row.manifest_digest)
      const retryMatch = await effectiveMatch(
        client,
        attemptId,
        'match' in input ? input.match : undefined,
        member.lotId,
      )
      await queueLotWork(
        client,
        config,
        row.batch_id,
        { id: member.jobId, subject_id: row.subject_id, stage: row.stage },
        {
          requeue: true,
          why: 'failed',
          retryMatch,
          step: { kept: input.stage_instructions ?? null },
        },
      )
    }
  }
}

/** Whether the attempt published the lot's stage output under its Match outcome now. */
export async function finishedIn(client: PoolClient, attemptId: string, lotId: string) {
  const finished = await client.query(
    `SELECT 1 FROM public.processing_proposal p
     WHERE p.attempt_id=$1
       AND convert_from(p.value_bytes,'UTF8')::jsonb->>'subject_id'=$2::text
       AND convert_from(p.value_bytes,'UTF8')::jsonb->>'schema_version' = ANY($3::text[])
       AND NOT EXISTS (SELECT 1 FROM public.processing_proposal_stale s WHERE s.proposal_id=p.id)
       AND EXISTS (SELECT 1 FROM public.processing_proposal_match pm
                   JOIN public.processing_match m ON m.lot_id=pm.lot_id
                   WHERE pm.proposal_id=p.id AND pm.outcome_revision=m.outcome_revision
                     AND pm.identity_revision=m.identity_revision)
     LIMIT 1`,
    [attemptId, lotId, ['research/1', 'images/1']],
  )
  return (finished.rowCount ?? 0) > 0
}

/**
 * Whether the lot's previous membership ended in a failure its requeue already answered. A Start
 * fresh since then queued it under a newer generation, which earns it a retry again.
 */
async function previousMembershipFailed(client: PoolClient, jobId: string, attemptId: string) {
  const rows = await client.query(
    `SELECT 1 FROM public.processing_attempt_lot m
     WHERE m.job_id=$1 AND m.attempt_id<>$2 AND m.state='failed'
       AND m.joined_at = (SELECT max(x.joined_at) FROM public.processing_attempt_lot x
                          WHERE x.job_id=$1 AND x.attempt_id<>$2)
       AND NOT EXISTS (SELECT 1 FROM public.processing_lot_restart r
                       WHERE r.job_id=$1 AND r.restarted_at > m.ended_at)`,
    [jobId, attemptId],
  )
  return (rows.rowCount ?? 0) > 0
}
