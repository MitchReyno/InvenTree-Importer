import type { PoolClient } from 'pg'
import type {
  StageModeDto,
  AgentSettingsDto,
  CaptureSnapshotDto,
  MatchBindingDto,
  MatchIdentityDto,
  MatchOutcomeDto,
} from '@invimport/contracts'
import { resolveSelection } from '#/agents/resolve-selection.ts'
import { readAgentSettings } from '#/agents/settings.ts'
import type { LockedMediaInputs } from '#/media/locked-inputs.service.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { checkJobCapacity, queueJob } from '#/processing/jobs.ts'
import { endUnclaimedStages, finishedIn, finishLotWork } from '#/processing/lot-work.ts'
import { sealedMatchFor, type MatchStage } from '#/processing/match-outcome.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { isSessionProfile } from '#/processing/session-policy.ts'
import { bindingContinues, effectiveMatch, stageModeOf } from './modes.ts'
import { notifyRevision } from '#/processing/currentness.ts'
import { currentBinding, readMatch, sameBinding, type MatchRow } from './state.ts'

const STAGES: readonly MatchStage[] = ['research', 'images']
/** Attempt states that end a stage's work; anything else is still the stage's current work. */
const ENDED = new Set(['superseded', 'cancelled', 'failed'])

/**
 * The identity proposals a stage starts from: Examine's identity and the amendments merged into
 * it; an operator's identity has only its amendments.
 */
export function pinsOf(identity: MatchIdentityDto) {
  const base = identity.kind === 'examine' ? [identity.proposal_id] : []
  return [...base, ...(identity.amendments ?? [])]
}

/** The agent settings stage attempts seal; none for profiles that need no provider. */
export async function stageSettings(client: PoolClient, config: ProcessingConfig) {
  const profile = config.profileId
  if (!profile || !isSessionProfile(profile) || profile === 'synthetic-session/1') {
    return undefined
  }
  return readAgentSettings(client, config, false)
}

interface StageJob {
  grouped: boolean
  jobId: string
  attemptId: string
  attemptState: string
  inputBytes: Buffer
  inputDigest: Buffer
  turnCount: string | null
}

async function stageJob(client: PoolClient, batchId: string, lotId: string, stage: MatchStage) {
  const rows = await client.query<{
    grouped: boolean
    job_id: string
    attempt_id: string | null
    job_state: string
    attempt_state: string
    manifest_bytes: Buffer | null
    manifest_digest: Buffer | null
    turn_count: string | null
  }>(
    // A lot that left its group has no live work there: an attempt holds it only while its
    // membership is active, so a lot that left is queued afresh rather than sent a mode.
    `SELECT j.id AS job_id, w.job_state, w.attempt_id, w.group_lineage_id IS NOT NULL AS grouped,
       CASE WHEN w.membership_state='active' THEN w.attempt_state ELSE 'superseded' END AS attempt_state,
       i.manifest_bytes, i.manifest_digest,
       s.turn_count::text AS turn_count
     FROM public.processing_job j
     JOIN public.processing_lot_work w ON w.job_id=j.id
     LEFT JOIN public.processing_input i ON i.id=w.input_id
     LEFT JOIN public.agent_session s ON s.attempt_id=w.attempt_id
     WHERE j.batch_id=$1 AND j.subject_id=$2 AND j.stage=$3
     FOR UPDATE OF j`,
    [batchId, lotId, stage],
  )
  const row = rows.rows[0]
  if (!row) {
    return undefined
  }
  if (!row.attempt_id || !row.manifest_bytes || !row.manifest_digest) {
    return { state: row.job_state }
  }
  const work = {
    grouped: row.grouped,
    jobId: row.job_id,
    attemptId: row.attempt_id,
    attemptState: row.attempt_state,
    inputBytes: row.manifest_bytes,
    inputDigest: row.manifest_digest,
    turnCount: row.turn_count,
  } satisfies StageJob
  return { state: row.job_state, work }
}

/** What the stage's current work was sealed with, and the mode it has applied since. */
async function workOf(client: PoolClient, job: StageJob) {
  const manifest = decodeSessionInput(job.inputBytes, job.inputDigest)
  if (manifest.schema_version !== 'bench-intake-input/7') {
    return undefined
  }
  const sealed = 'match' in manifest ? manifest.match : undefined
  return {
    pins: manifest.pinned_proposal_ids,
    sealed,
    effective: await effectiveMatch(
      client,
      job.attemptId,
      sealed,
      'subject_id' in manifest ? (manifest.subject_id ?? undefined) : undefined,
    ),
  }
}

/** Whether the stage's current work is working under this outcome, identity and Capture binding. */
function workingUnder(
  work: NonNullable<Awaited<ReturnType<typeof workOf>>>,
  outcome: MatchOutcomeDto,
  pins: readonly string[],
  binding: MatchBindingDto,
) {
  return (
    work.effective?.outcome?.revision === outcome.revision &&
    sameBinding(work.effective?.binding, binding) &&
    samePins(work.pins, pins)
  )
}

/** Whether two pin lists name the same proposals; an input keeps its pins sorted. */
function samePins(left: readonly string[], right: readonly string[]) {
  const set = new Set(right)
  return left.length === right.length && left.every((id) => set.has(id))
}

/**
 * Whether a session that has run can take the outcome as a `match` item rather than start again:
 * it was sealed for the same lot binding, and the lot's identity is its sealed identity with at
 * most the amendments it published itself added.
 */
async function continuable(
  client: PoolClient,
  job: StageJob,
  work: NonNullable<Awaited<ReturnType<typeof workOf>>>,
  pins: readonly string[],
  binding: MatchBindingDto,
  outcome: MatchOutcomeDto,
) {
  const started = job.attemptState !== 'queued' || (job.turnCount ?? '0') !== '0'
  if (!started || !bindingContinues(work.effective?.binding, binding, outcome.basis)) {
    return false
  }
  const wanted = new Set(pins)
  if (!work.pins.every((id) => wanted.has(id))) {
    return false
  }
  const sealed = new Set(work.pins)
  const added = pins.filter((id) => !sealed.has(id))
  if (!added.length) {
    return true
  }
  const own = await client.query<{ own: number }>(
    `SELECT count(*)::int AS own FROM public.processing_proposal p
     WHERE p.id = ANY($1::uuid[]) AND public.processing_proposal_job(p.id)=$2`,
    [added, job.jobId],
  )
  return own.rows[0]?.own === added.length
}

/**
 * Settle the outcome for stages the lot already has. Skip finished or unchanged work,
 * deliver new modes to continuing sessions and identify stages that need fresh jobs.
 * Caller holds the Capture and Match locks.
 */
export async function reconcileOutcomeStages(
  client: PoolClient,
  snapshot: CaptureSnapshotDto,
  lotId: string,
  outcome: MatchOutcomeDto,
  identity: MatchIdentityDto,
  keptOutcome: boolean,
) {
  const pins = pinsOf(identity)
  const binding = await currentBinding(client, lotId)
  const existing: MatchStage[] = []
  const fresh: MatchStage[] = []
  for (const stage of STAGES) {
    const entry = await stageJob(client, snapshot.id, lotId, stage)
    const job = entry?.work
    const live = job !== undefined && !ENDED.has(job.attemptState)
    const mode = stageModeOf(outcome, stage)
    if (outcome[stage].mode === 'skipped') {
      // The stage has nothing left to do: work that hasn't started is superseded, and so is a
      // session that has run (an identify session whose decision skips Research), its
      // amendments kept; a turn still running settles as superseded and keeps its slot till then.
      if (live) {
        // A lot a group holds leaves it finished, and the group goes on with its other lots.
        await finishLotWork(client, job.jobId)
      }
      await endUnclaimedStages(client, lotId, [stage], 'superseded')
      continue
    }
    // A stage the outcome holds, as Images while Research identifies the lot, waits unqueued.
    if (!mode) {
      continue
    }
    // Keeping the decision preserves a terminal operator action and any existing queue
    // generation. A new identity or decision can queue the stage afresh.
    if (keptOutcome && entry && ['cancelled', 'failed', 'unclaimed'].includes(entry.state)) {
      continue
    }
    if (
      keptOutcome &&
      entry?.state === 'ready' &&
      job &&
      (await finishedIn(client, job.attemptId, lotId))
    ) {
      continue
    }
    const work = live ? await workOf(client, job) : undefined
    if (work && workingUnder(work, outcome, pins, binding)) {
      // A search can hold a member mid-turn. Give its unfinished work a continuation when
      // the hold clears, including when the decision kept the very same outcome revision.
      const interrupted =
        keptOutcome && job?.grouped && (job.attemptState !== 'queued' || job.turnCount !== '0')
      if (!interrupted || (await finishedIn(client, job.attemptId, lotId))) {
        continue
      }
    }
    // A session already working on the lot gets its new mode as a `match` item, once per
    // search, outcome and identity, and carries on in the same conversation.
    if (work && job && (await continuable(client, job, work, pins, binding, outcome))) {
      const row = await readMatch(client, lotId)
      if (row) {
        await sendMatchItem(client, snapshot, job.jobId, row, outcomeFrom(work), outcome, mode)
        continue
      }
    }
    if (entry) {
      existing.push(stage)
    } else {
      fresh.push(stage)
    }
  }
  return { existing, fresh, pins, binding }
}

/** Queue the selected existing or fresh jobs for the decision. */
export async function queuePlannedStages(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  lotId: string,
  outcome: MatchOutcomeDto,
  media: LockedMediaInputs,
  plan: Awaited<ReturnType<typeof reconcileOutcomeStages>>,
  stages: MatchStage[],
  settings?: AgentSettingsDto,
) {
  const { pins, binding } = plan
  const queueable = settings ? stages.filter((stage) => resolveSelection(settings, stage)) : stages
  if (!queueable.length) {
    return []
  }
  // The identity revision the work starts from, which its amendments build on.
  const row = await readMatch(client, lotId)
  await checkJobCapacity(client, snapshot.id, [lotId], [...queueable])
  for (const stage of queueable) {
    await queueJob(client, config, snapshot, lotId, stage, [], media, pins, {
      lockSettings: false,
      settings,
      inputVersion: 'bench-intake-input/7',
      match: {
        ...sealedMatchFor(outcome, stage, binding),
        ...(row ? { identity_revision: row.identityRevision.toString() } : {}),
      },
    })
  }
  return queueable
}

/** The outcome revision a session's work was under, for the `match` item's `from`. */
function outcomeFrom(work: NonNullable<Awaited<ReturnType<typeof workOf>>>) {
  return BigInt(work.effective?.outcome?.revision ?? '0')
}

/**
 * Sends a session already working on the lot its new mode, as a `match` item naming the search
 * generation, outcome and identity revision it is for, rather than starting it again. The item
 * applies only when the session acknowledges it while all three are still the lot's.
 */
export async function sendMatchItem(
  client: PoolClient,
  snapshot: Pick<CaptureSnapshotDto, 'revision'>,
  lineageId: string,
  row: Pick<MatchRow, 'lotId' | 'settledGeneration' | 'identityRevision'>,
  from: bigint,
  outcome: MatchOutcomeDto,
  mode: StageModeDto,
) {
  const to = outcome.revision
  const generation = row.settledGeneration.toString()
  const identityRevision = row.identityRevision.toString()
  await notifyRevision(
    client,
    lineageId,
    `match:${row.lotId}:${generation}:${to}:${identityRevision}`,
    {
      fields: ['identity'],
      reason: `Match settled the lot: work in ${mode.mode} mode from now on. Acknowledge this item (read_inbox again) before publishing in the new mode.`,
      changes: [
        {
          kind: 'match',
          lot_id: row.lotId,
          from: from > 0n ? from.toString() : null,
          to,
          generation,
          identity_revision: identityRevision,
          mode,
        },
      ],
    },
    { origin: { by: 'match' }, briefRevision: snapshot.revision },
  )
}
