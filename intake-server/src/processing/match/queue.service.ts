import type { PoolClient } from 'pg'
import type {
  StageModeDto,
  AgentSettingsDto,
  CaptureSnapshotDto,
  MatchBindingDto,
  MatchIdentityDto,
  MatchOutcomeDto,
  SealedMatchDto,
} from '@invimport/contracts'
import { resolveSelection } from '#/agents/resolve-selection.ts'
import { readAgentSettings } from '#/agents/settings.service.ts'
import type { LockedMediaInputs } from '#/media/locked-inputs.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { checkJobCapacity, queueJob } from '#/processing/jobs/job-queue.service.ts'
import {
  decideGuidance,
  decisionChanges,
  HOLD_OVER,
} from '#/processing/identity-notices.service.ts'
import { endUnclaimedStages, finishedIn, finishLotWork } from '#/processing/lot-work.service.ts'
import { sealedMatchFor, type MatchStage } from '#/processing/match-outcome.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { pinsOf } from './identity.service.ts'
import { bindingContinues, effectiveMatch, stageModeOf } from './modes.service.ts'
import { notifyRevisionOnce } from '#/processing/currentness.service.ts'
import { currentBinding, readMatch, sameBinding, type MatchRow } from './state.service.ts'
import { stageJob, type StageJob } from './stage-work.service.ts'

const STAGES: readonly MatchStage[] = ['research', 'images']
/** Attempt states that end a stage's work; anything else is still the stage's current work. */
const ENDED = new Set(['superseded', 'cancelled', 'failed'])

/** The agent settings stage attempts seal; none for profiles that need no provider. */
export async function stageSettings(client: PoolClient, config: ProcessingConfig) {
  const profile = config.profileId
  if (profile === 'synthetic-session/1') {
    return undefined
  }
  return readAgentSettings(client, config, false)
}

/** What the stage's current work was sealed with, and the mode it has applied since. */
async function workOf(client: PoolClient, job: StageJob) {
  const manifest = decodeSessionInput(job.inputBytes, job.inputDigest)
  const sealed = 'match' in manifest ? manifest.match : undefined
  return {
    effective: await effectiveMatch(
      client,
      job.attemptId,
      sealed,
      manifest.subject_id ?? undefined,
    ),
  }
}

/** Whether the stage's current work is working under this outcome, identity and Capture binding. */
function workingUnder(
  work: Awaited<ReturnType<typeof workOf>>,
  outcome: MatchOutcomeDto,
  identityRevision: bigint,
  binding: MatchBindingDto,
) {
  return (
    work.effective?.outcome?.revision === outcome.revision &&
    sameBinding(work.effective?.binding, binding) &&
    work.effective?.identity_revision === identityRevision.toString()
  )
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
  const row = await readMatch(client, lotId)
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
    if (work && row && workingUnder(work, outcome, row.identityRevision, binding)) {
      // A search can hold a member mid-turn. Give its unfinished work a continuation when
      // the hold clears, including when the decision kept the very same outcome revision.
      const interrupted =
        keptOutcome && job?.grouped && (job.attemptState !== 'queued' || job.turnCount !== '0')
      if (!interrupted || (await finishedIn(client, job.attemptId, lotId))) {
        continue
      }
    }
    // A session holding the lot, started or not, gets its new mode and identity as a `match` item,
    // once per search, outcome and identity, and carries on in the same conversation.
    if (work && job && row && bindingContinues(work.effective?.binding, binding, outcome.basis)) {
      await sendMatchItem(client, snapshot, job.jobId, row, work.effective, outcome, mode)
      continue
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
    await queueJob(client, config, snapshot, lotId, stage, media, pins, {
      lockSettings: false,
      settings,
      match: {
        ...sealedMatchFor(outcome, stage, binding),
        ...(row ? { identity_revision: row.identityRevision.toString() } : {}),
      },
    })
  }
  return queueable
}

/**
 * Sends a session already working on the lot its new mode, as a `match` item naming the search
 * generation, outcome and identity revision it is for, rather than starting it again. The item
 * applies only when the session acknowledges it while all three are still the lot's. It also names
 * what the identity changed from and the outputs the session must decide on.
 */
export async function sendMatchItem(
  client: PoolClient,
  snapshot: Pick<CaptureSnapshotDto, 'revision'>,
  lineageId: string,
  row: MatchRow,
  /** The match the session works under now. */
  under: SealedMatchDto | undefined,
  outcome: MatchOutcomeDto,
  mode: StageModeDto,
) {
  const to = outcome.revision
  const from = BigInt(under?.outcome?.revision ?? '0')
  const decision = await decisionChanges(client, row, lineageId, under?.identity_revision)
  const guidance = decideGuidance(decision.changes)
  const generation = row.settledGeneration.toString()
  const identityRevision = row.identityRevision.toString()
  // Once: its list of outputs may differ by the next time the same settlement is read.
  await notifyRevisionOnce(
    client,
    lineageId,
    `match:${row.lotId}:${generation}:${to}:${identityRevision}`,
    {
      fields: ['identity'],
      reason: `Match settled the lot: work in ${mode.mode} mode from now on. ${HOLD_OVER} Acknowledge this item (read_inbox again) before publishing in the new mode.${guidance ? ` ${guidance}` : ''}`,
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
        ...decision.changes,
      ],
    },
    { origin: { by: 'match' }, briefRevision: snapshot.revision },
  )
}
