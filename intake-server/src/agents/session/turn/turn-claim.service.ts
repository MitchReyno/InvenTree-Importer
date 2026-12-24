import { clock, sleep } from '#/time/clock.ts'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { claimPinnedIdentity } from '#/processing/stable-identity.service.ts'
import { claimGate } from '../claim-gate.service.ts'
import { owedModes } from '#/processing/match/modes.service.ts'
import { supersedeJobAttempts } from '#/processing/jobs/job-queue.service.ts'
import { lotGroupOf } from '#/processing/lot-groups.service.ts'
import { claimGroupLots, memberWork } from '../group/group-turn.service.ts'
import { deliveryLineages, resumeWithdrawn } from '../lot-delivery.service.ts'
import type { Pool, PoolClient } from 'pg'
import type { SessionInputDto, SessionStateDto } from '@invimport/contracts'
import { transaction } from '#/db/database.ts'
import { sha256 } from '#/db/authority.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { expectedToolProfile } from '#/processing/stage-policy.service.ts'
import { requireSupervisorFence, type SupervisorFence } from '#/agents/supervisor-fence.service.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import { claimSessionSlot, recordSlotTurn, releaseSessionSlot } from '../slots.service.ts'
import { workerRuns } from '../worker-profiles.ts'
import { lockBatchArchivedShared } from '#/capture/reads.service.ts'
import { readStageInstructions } from '#/processing/reads.service.ts'
import { selectProviderSession, updateStartupTimeouts } from '../sessions.repository.ts'
import { selectTurnSession } from '../session-reads.repository.ts'
import { selectBatchPause } from '#/agents/pauses.repository.ts'
import { selectResumeState } from '../resumes.repository.ts'
import { setSessionState, publish, transitionHint } from '../session-transition.service.ts'
import {
  openQuestionsOf,
  openingBriefForInput,
  openingManifest,
  turnPending,
} from './turn-opening.service.ts'

const SLOT_WAIT_MS = 500
const SLOT_WAIT_LIMIT_MS = 30_000

/** What a claim needs of the runner's dependencies. */
export interface TurnClaimDeps {
  pool: Pool
  config: ProcessingConfig
  fence?: SupervisorFence
  turnCapacity?: () => number
}

/** The tool profile a session's input must seal: its profile's for `/6`, the stage one for `/7`. */
function sealedToolProfile(manifest: SessionInputDto) {
  return expectedToolProfile(manifest.profile_id, manifest.schema_version)
}

/**
 * A `/7` session's stage pack, checked against the digest its input sealed, as the profile's
 * instructions are; null for `/6`, which has none.
 */
async function sealedStagePack(client: PoolClient, manifest: SessionInputDto) {
  if (manifest.schema_version !== 'bench-intake-input/7') {
    return null
  }
  const rows = await readStageInstructions(client, manifest.profile_id, manifest.stage)
  const pack = rows.rows[0]
  if (
    !pack ||
    pack.instruction_digest.toString('hex') !== manifest.stage_instructions_sha256 ||
    !sha256(pack.instruction_bytes).equals(pack.instruction_digest)
  ) {
    throw new NativeSessionError('agent_input_invalid')
  }
  return pack.instruction_bytes.toString('utf8')
}

/**
 * The state a wake moved the session from, or for a turn's own requeue the one it would have
 * settled in without the inbox.
 */
async function stateBeforeWake(
  client: PoolClient,
  attemptId: string,
  jobId: string,
): Promise<SessionStateDto> {
  const kept = await selectResumeState(client, attemptId)
  if (kept.rows[0]) {
    return kept.rows[0].from_state
  }
  return (await openQuestionsOf(client, attemptId, jobId)) ? 'waiting_input' : 'finished'
}

/** Whether the claim put a resume with nothing left to do back to its earlier state. */
export function isIdleClaim(claimed: unknown): claimed is readonly ['idle', SessionStateDto] {
  return Array.isArray(claimed)
}

/** Runs one provider turn for a queued session and settles its next state. */
/**
 * Claims the session's next turn with a slot, or says why it can't start: undefined without a
 * free slot, for which the caller waits.
 */
export async function claimTurn(deps: TurnClaimDeps, attemptId: string) {
  const { pool, config } = deps

  return transaction(pool, async (client) => {
    // First, before any row lock: a worker that lost its lock claims nothing.
    await requireSupervisorFence(client, deps.fence, 'ownership')
    const rows = await selectTurnSession(client, attemptId)
    const row = rows[0]
    const group = row ? await lotGroupOf(client, attemptId) : undefined
    if (!row || row.lineageId !== (group ? group.lineageId : row.jobId)) {
      throw new Error('session_not_queued')
    }
    // The retained command, not the workflow that delivered the attempt, binds the account.
    if (
      row.actorId !== config.actorId ||
      row.targetId !== config.targetId ||
      row.targetContextId !== config.targetContextId
    ) {
      throw new Error('session_command_binding_invalid')
    }
    // Capture first: a share lock on the batch orders this claim against a concurrent archive.
    const batch = await lockBatchArchivedShared(client, row.batchId)
    // A paused batch's sessions stay queued, their inbox kept, until Resume. Read under the
    // batch's share lock, so a Pause or Resume committing now is ordered with this claim.
    const paused = await selectBatchPause(client, row.batchId)
    // Archived work does not run; it stays queued and is not woken while archived.
    const held = batch[0].archived
      ? ('archived' as const)
      : paused.length
        ? ('paused' as const)
        : undefined
    if (held) {
      return held
    }
    const manifest = decodeSessionInput(row.inputBytes, row.inputDigest)
    // Drain a sealed VM turn on its paired deployment. A VM worker must also leave
    // pre-existing host turns for their original worker.
    // TODO(BI-011): the `bridge` wait serves only tests; remove it with that route.
    if (
      !workerRuns(config.profileId, manifest.profile_id) ||
      (manifest.schema_version === 'bench-intake-input/7' &&
        manifest.profile_id === 'synthetic-session/1' &&
        config.syntheticRoute === 'bridge')
    ) {
      return 'waiting' as const
    }
    if (
      row.instructionDigest.toString('hex') !== manifest.instruction_sha256 ||
      !sha256(row.instructions).equals(row.instructionDigest)
    ) {
      throw new NativeSessionError('agent_input_invalid')
    }
    // The sealed tool profile, and for `/7` the stage pack, are checked as the profile is.
    if (manifest.tool_profile_version !== sealedToolProfile(manifest)) {
      throw new NativeSessionError('agent_input_invalid')
    }
    const stagePack = await sealedStagePack(client, manifest)
    // Superseded before it started (its lot regrouped, or a new attempt replaced it): settle
    // the session and never run it.
    if (row.attemptState === 'superseded' || row.attemptState === 'cancelled') {
      await setSessionState(client, attemptId, row.jobId, 'cancelled', ['queued'])
      await publish(client, row.batchId, 'session_changed')
      return 'cancelled' as const
    }
    if (row.state !== 'queued') {
      throw new Error('session_not_queued')
    }
    // A lot group checks each of its lots: one that can't go on leaves the group, one Match
    // holds waits, and the session runs while any lot can.
    const groupLots = group ? await claimGroupLots(client, group, row.turnCount) : undefined
    if (groupLots?.state === 'cancelled') {
      await setSessionState(client, attemptId, row.jobId, 'cancelled', ['queued'])
      await publish(client, row.batchId, 'processing_changed')
      return 'cancelled' as const
    }
    if (groupLots?.state === 'waiting') {
      if (groupLots.changed) {
        await publish(client, row.batchId, 'processing_changed')
      }
      return 'waiting' as const
    }
    // The claim's prerequisites (`claimGate`): a retired lot's session, or a first turn whose
    // identity broke, is settled for good; Match, a broken identity or Inventory's successors wait.
    const gate = await claimGate(
      client,
      {
        manifest,
        grouped: group !== undefined,
        turnCount: row.turnCount,
        attemptId,
        jobId: row.jobId,
        batchId: row.batchId,
      },
      claimPinnedIdentity,
    )
    if (gate.kind === 'cancel') {
      await supersedeJobAttempts(client, row.jobId)
      await setSessionState(client, attemptId, row.jobId, 'cancelled', ['queued'])
      await publish(client, row.batchId, 'processing_changed')
      return 'cancelled' as const
    }
    if (gate.kind === 'wait') {
      if (gate.repaired) {
        await publish(client, row.batchId, 'processing_changed')
      }
      return 'waiting' as const
    }
    // A resume with nothing left to do goes back to the state its last turn left it in.
    if (await resumeWithdrawn(client, { ...row, attemptId }, group)) {
      const idle = await stateBeforeWake(client, attemptId, row.jobId)
      const settled = await setSessionState(client, attemptId, row.jobId, idle, ['queued'])
      // The retry it was queued for is abandoned, and with it any run of startup timeouts.
      await updateStartupTimeouts(client, 0, attemptId)
      await publish(client, row.batchId, transitionHint(idle, settled))
      if (settled === 'cancelled') {
        return 'cancelled' as const
      }
      return ['idle', idle] as const
    }
    // Without a free slot the session stays queued; the caller waits and tries again.
    if (!(await claimSessionSlot(client, config, attemptId, deps.turnCapacity))) {
      if (groupLots?.changed) {
        await publish(client, row.batchId, 'processing_changed')
      }
      return undefined
    }
    const state = await setSessionState(client, attemptId, row.jobId, 'running', ['queued'], {
      countTurn: true,
    })
    if (state === 'cancelled') {
      await releaseSessionSlot(client, attemptId)
      await publish(client, row.batchId, 'session_changed')
      return 'cancelled' as const
    }
    if (state !== 'running') {
      throw new Error('session_not_queued')
    }
    // The turn this claim committed, read under the session row's lock: a duplicate workflow
    // may have run and requeued the session since `row` was read.
    const claimedRows = await selectProviderSession(client, attemptId)
    const claimedTurn = claimedRows[0].turnCount
    await recordSlotTurn(client, attemptId, claimedTurn)
    const capability = await issueSessionCapability(client, attemptId)
    const runnableLineages = new Set(
      group ? await deliveryLineages(client, group, row.turnCount > 0n) : [],
    )
    const lots = group ? await memberWork(client, attemptId) : undefined
    const openingLots =
      lots && claimedRows[0].providerSessionId === null
        ? await Promise.all(
            lots.map(async (lot) => ({
              lotId: lot.lotId,
              brief: await openingBriefForInput(client, lot.manifest),
            })),
          )
        : undefined
    await publish(client, row.batchId, 'processing_changed')
    return {
      ...row,
      turnCount: claimedTurn - 1n,
      providerSessionId: claimedRows[0].providerSessionId,
      manifest,
      opening: await openingManifest(client, manifest),
      stagePack,
      capability,
      group,
      // The modes this turn starts owing a continuation for: spent only when it settles having
      // run. A lot group spends only the debts of lots this turn can work on.
      owedAtStart: group
        ? await owedModes(
            client,
            attemptId,
            (await memberWork(client, attemptId))
              .filter((lot) => runnableLineages.has(lot.jobId))
              .map((lot) => lot.lotId),
          )
        : await owedModes(client, attemptId),
      lots,
      openingLots,
      pending: await turnPending(client, { group, jobId: row.jobId }, attemptId),
    }
  })
}

/**
 * Tries `claim` until it gives a result, or gives `queued` once the wait's limit passes or the
 * worker shuts down. A bounded wait: the workflow gives its worker back and the wake sweep starts
 * another.
 */
export async function waitForClaim<Claimed>(
  claim: () => Promise<Claimed | undefined>,
  signal: AbortSignal,
): Promise<Claimed | 'queued'> {
  const waitUntil = clock.now() + SLOT_WAIT_LIMIT_MS
  let claimed = await claim()
  while (!claimed) {
    await sleep(SLOT_WAIT_MS, { signal }).catch(() => undefined)
    if (signal.aborted || clock.now() > waitUntil) {
      return 'queued'
    }
    claimed = await claim()
  }
  return claimed
}
