import { holdInGroups } from '#/processing/lot-groups.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { and, eq, isNull } from 'drizzle-orm'
import { canonicalRecord } from '@invimport/contracts/json'
import type { CaptureSnapshotDto, MatchIdentityDto, MatchOutcomeDto } from '@invimport/contracts'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { appendEvent, sha256 } from '#/db/authority.ts'
import { captureInTransaction, lockCaptureForInputs } from '#/capture/repository.ts'
import { prepareMediaTransaction } from '#/media/transaction.ts'
import type { LockedMediaInputs } from '#/media/locked-inputs.ts'
import type { ProcessingConfig } from '#/processing/attempts.ts'
import { notifyRevision } from '#/processing/currentness.ts'
import { reserveProcessingMedia } from '#/processing/media.ts'
import { ProcessingError } from '#/processing/model.ts'
import { CaptureError } from '#/capture/model.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { configuredInputVersion } from '#/processing/stage-policy.ts'
import {
  coveredOf,
  IDENTIFY_MODES,
  nextStep,
  outcomeRecord,
  questionCoveredOf,
  type MatchResult,
  type MatchStanding,
} from './outcome.ts'
import { matchQuestion } from './questions.ts'
import { questionAmendmentCurrent } from './modes.ts'
import { queuePlannedStages, reconcileOutcomeStages, stageSettings } from './queue.ts'
import {
  processingMatches,
  processingMatchOutcomes,
  processingMatchQuestions,
  processingMatchSearches,
} from './schema.ts'
import {
  requestKeysDigest,
  outcomePinned,
  currentBinding,
  currentOutcome,
  decodeIdentity,
  latestOutcome,
  sameBinding,
  decodeRequest,
  lockMatch,
  type MatchRequest,
  type MatchRow,
} from './state.ts'
import { decodeQuestionContent, type StoredQuestion } from './stored-question.ts'

/** Runs a request's reads, outside any transaction. */
export type MatchSearch = (request: MatchRequest) => Promise<MatchResult>

const LOT_STAGES = ['research', 'images'] as const

/** The open question on a lot, as its content was stored. */
async function openQuestion(client: PoolClient, row: MatchRow) {
  if (!row.questionId) {
    return undefined
  }
  const rows = await executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(processingMatchQuestions)
      .where(
        and(
          eq(processingMatchQuestions.id, row.questionId),
          eq(processingMatchQuestions.state, 'open'),
        ),
      ),
  )
  return rows[0]
}

/** The InvenTree Part a lot is bound to in Capture, or null for a draft Part or none. */
export function captureTargetOf(snapshot: CaptureSnapshotDto, lotId: string) {
  const lot = snapshot.lots.find((candidate) => candidate.id === lotId)
  const part = snapshot.parts.find((candidate) => candidate.id === lot?.part_subject_id)
  return part?.choice.mode === 'set' ? part.choice.value.pk : null
}

/** What the lot had when its search settled: its outcome, any open question and its identity. */
export async function standingOf(
  client: PoolClient,
  row: MatchRow,
  snapshot?: CaptureSnapshotDto,
): Promise<MatchStanding> {
  // Only an outcome decided for this identity and key set stands; none is carried to another.
  const inForce = await currentOutcome(client, row)
  const outcome =
    inForce && (await outcomePinned(client, row, inForce, row.searchGeneration))
      ? inForce
      : undefined
  const recorded = await latestOutcome(client, row.lotId)

  const chosen = async (generation: bigint) =>
    (await requestReason(client, row.lotId, generation)) === 'operator_choice'

  const question = await openQuestion(client, row)
  const content = question ? decodeQuestionContent(question) : undefined
  return {
    identity: decodeIdentity(row),
    ...(outcome
      ? {
          outcome: {
            outcome: outcome.outcome,
            covered: outcome.covered,
            targetPartPk: outcome.targetPartPk,
            chosen: await chosen(outcome.generation),
          },
        }
      : {}),
    ...(recorded
      ? { recorded: { outcome: recorded.outcome, chosen: await chosen(recorded.generation) } }
      : {}),
    ...(snapshot ? { captureTarget: captureTargetOf(snapshot, row.lotId) } : {}),
    ...(question && content
      ? {
          openQuestion: {
            kind: question.kind,
            covered: questionCoveredOf(content),
            identity: await requestIdentity(client, row.lotId, question.generation),
            pinned: await questionPinned(client, row, question.generation, row.searchGeneration),
            bindingCurrent:
              question.binding === null ||
              sameBinding(question.binding, await currentBinding(client, row.lotId)),
            fromAmendment:
              (await requestReason(client, row.lotId, question.generation)) ===
                'amendment_question' && (await questionAmendmentCurrent(client, question.id)),
          },
        }
      : {}),
  }
}

/** The identity a request of the lot searched for. */
async function requestIdentity(client: PoolClient, lotId: string, generation: bigint) {
  const rows = await client.query<{ request_bytes: Buffer }>(
    'SELECT request_bytes FROM public.processing_match_search WHERE lot_id=$1 AND generation=$2',
    [lotId, generation.toString()],
  )
  return rows.rows[0] ? decodeRequest(rows.rows[0].request_bytes).identity : undefined
}

/**
 * Whether a question asked at one generation was asked for the same identity core and key set as
 * the lot's request at another: its pin. A question asked for another identity is asked anew.
 */
export async function questionPinned(
  client: PoolClient,
  row: MatchRow,
  asked: bigint,
  now: bigint,
) {
  const [askedIdentity, nowIdentity] = await Promise.all([
    requestIdentity(client, row.lotId, asked),
    requestIdentity(client, row.lotId, now),
  ])

  const core = (identity: MatchIdentityDto | undefined) => {
    if (!identity) {
      return null
    }
    const { notes: _notes, ...rest } = identity
    return canonicalRecord(rest)
  }

  if (core(askedIdentity) !== core(nowIdentity)) {
    return false
  }
  const [askedDigest, nowDigest] = await Promise.all([
    requestKeysDigest(client, row.lotId, asked),
    requestKeysDigest(client, row.lotId, now),
  ])
  return askedDigest !== undefined && nowDigest !== undefined && askedDigest.equals(nowDigest)
}

/** Why a request of the lot was made. */
export async function requestReason(client: PoolClient, lotId: string, generation: bigint) {
  const rows = await client.query<{ request_bytes: Buffer }>(
    'SELECT request_bytes FROM public.processing_match_search WHERE lot_id=$1 AND generation=$2',
    [lotId, generation.toString()],
  )
  return rows.rows[0] ? decodeRequest(rows.rows[0].request_bytes).reason : undefined
}

/** Closes the lot's open question, if any: answered, or superseded by a newer one. */
export async function closeQuestion(
  client: PoolClient,
  row: MatchRow,
  state: 'answered' | 'superseded',
) {
  if (!row.questionId) {
    return
  }
  await client.query(
    `UPDATE public.processing_match_question SET state=$2, closed_at=now()
     WHERE id=$1 AND state='open'`,
    [row.questionId, state],
  )
}

/** Opens a question on the lot, advancing its outcome revision. Returns the new revision. */
export async function openMatchQuestion(
  client: PoolClient,
  row: MatchRow,
  question: StoredQuestion,
  generation: bigint,
) {
  await closeQuestion(client, row, 'superseded')
  const revision = row.outcomeRevision + 1n
  const id = randomUUID()
  const bytes = Buffer.from(canonicalRecord(question))
  await executeDatabaseQuery(
    queryDatabase(client)
      .insert(processingMatchQuestions)
      .values({
        id,
        lotId: row.lotId,
        batchId: row.batchId,
        generation,
        outcomeRevision: revision,
        kind: question.kind,
        questionBytes: bytes,
        questionDigest: sha256(bytes),
        state: 'open',
      }),
  )
  // A lot group working on the lot is told on its own path: the lot is held, its peers go on.
  await holdInGroups(client, row.lotId, id)
  return { id, revision }
}

/** Records a new outcome at the next revision. */
export async function recordOutcome(
  client: PoolClient,
  row: MatchRow,
  input: {
    basis: MatchOutcomeDto['basis']
    modes: Pick<MatchOutcomeDto, 'research' | 'images'>
    covered: string
    generation: bigint
    targetPartPk?: string
    questionId?: string
  },
) {
  const revision = row.outcomeRevision + 1n
  const outcome = outcomeRecord(row.lotId, revision, input.basis, input.modes)
  const bytes = Buffer.from(canonicalRecord(outcome))
  // Pinned to the identity and key set it was decided for: the lot's now, and its request's.
  const pin = await executeDatabaseQuery(
    queryDatabase(client)
      .select({ identityRevision: processingMatches.identityRevision })
      .from(processingMatches)
      .where(eq(processingMatches.lotId, row.lotId)),
  )
  await executeDatabaseQuery(
    queryDatabase(client)
      .insert(processingMatchOutcomes)
      .values({
        lotId: row.lotId,
        revision,
        generation: input.generation,
        outcomeBytes: bytes,
        outcomeDigest: sha256(bytes),
        targetPartPk: input.targetPartPk ?? null,
        coveredBytes: Buffer.from(input.covered),
        questionId: input.questionId ?? null,
        identityRevision: pin[0]?.identityRevision ?? row.identityRevision,
        keysDigest: (await requestKeysDigest(client, row.lotId, input.generation)) ?? null,
      }),
  )
  return outcome
}

/**
 * Tells the lot's stage sessions that its Match outcome moved on, when they exist; a stage that
 * hasn't started reads the outcome from its own input, and a first outcome replaces none.
 */
export async function tellOutcome(
  client: PoolClient,
  snapshot: Pick<CaptureSnapshotDto, 'id' | 'archived' | 'revision'>,
  lotId: string,
  from: bigint,
  to: bigint,
  /** The stages the new outcome skips, if it has one: they have nothing left to do. */
  skipped: readonly string[] = [],
) {
  // A lot's first outcome changes nothing a session was sealed with, and an archived batch's
  // sessions are told nothing.
  if (from === 0n || snapshot.archived) {
    return
  }
  const batchId = snapshot.id
  const briefRevision = snapshot.revision
  // Work already sealed under the new outcome reads it from its own input, and a session given
  // the outcome's mode as a `match` item reads it there.
  const lineages = await client.query<{ id: string }>(
    `SELECT j.id FROM public.processing_job j
     JOIN public.processing_lot_work w ON w.job_id=j.id
     JOIN public.processing_input i ON i.id=w.input_id
     WHERE j.batch_id=$1 AND j.subject_id=$2 AND j.stage IN ('research','images')
       AND (w.group_lineage_id IS NULL OR w.membership_state='active')
       AND NOT (j.stage = ANY($3::text[]))
       AND (convert_from(i.manifest_bytes,'UTF8')::jsonb #>> '{match,outcome,revision}')
           IS DISTINCT FROM $4
       AND NOT EXISTS (
         SELECT 1 FROM public.agent_session_inbox x
         CROSS JOIN LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(x.payload->'changes')='array' THEN x.payload->'changes' ELSE '[]'::jsonb END
         ) AS c(change)
         WHERE x.session_lineage_id=j.id AND x.kind='revision'
           AND c.change->>'kind'='match' AND c.change ? 'mode'
           AND c.change->>'lot_id'=$2::text AND c.change->>'to'=$4)
     ORDER BY j.id`,
    [batchId, lotId, [...skipped], to.toString()],
  )
  for (const lineage of lineages.rows) {
    await notifyRevision(
      client,
      lineage.id,
      `match:${lotId}:${to}`,
      {
        fields: ['identity'],
        reason: "Match changed the lot's outcome; its stages run in the mode the new outcome sets.",
        changes: [
          {
            kind: 'match',
            lot_id: lotId,
            from: from.toString(),
            to: to.toString(),
          },
        ],
      },
      { origin: { by: 'match' }, briefRevision },
    )
  }
}

/**
 * Apply the outcome to existing work first. Fresh jobs are optional: a media, capacity or
 * settings refusal leaves the verdict and existing members' continuations committed.
 */
export async function settleOutcomeStages(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  lotId: string,
  outcome: MatchOutcomeDto,
  row: MatchRow,
  media: LockedMediaInputs | undefined,
  keptOutcome = false,
) {
  const lot = snapshot.lots.find((candidate) => candidate.id === lotId)
  if (
    !lot ||
    lot.retired === true ||
    snapshot.archived ||
    configuredInputVersion(config) !== 'bench-intake-input/7'
  ) {
    return []
  }
  const plan = await reconcileOutcomeStages(
    client,
    snapshot,
    lotId,
    outcome,
    decodeIdentity(row),
    keptOutcome,
  )
  if (!media) {
    return []
  }
  // Replacing a lot job's obsolete attempt uses its existing row. A fresh sibling that
  // cannot fit the batch limit must not undo that replacement.
  const queued = []
  for (const stages of [plan.existing, plan.fresh]) {
    if (!stages.length) {
      continue
    }
    await client.query('SAVEPOINT match_queue')
    try {
      const settings = await stageSettings(client, config)
      const accepted = await queuePlannedStages(
        client,
        config,
        snapshot,
        lotId,
        outcome,
        media,
        plan,
        stages,
        settings,
      )
      queued.push(...accepted)
    } catch (error) {
      if (!refused(error)) {
        throw error
      }
      await client.query('ROLLBACK TO SAVEPOINT match_queue')
    }
    await client.query('RELEASE SAVEPOINT match_queue')
  }
  return queued
}

/** The Match state an outcome in force leaves the lot in. */
export function outcomeState(outcome: MatchOutcomeDto) {
  switch (outcome.basis.kind) {
    case 'clear':
      return 'clear' as const
    case 'decision':
      return 'decided' as const
    case 'identify':
      return 'identifying' as const
  }
}

/** The stages an outcome in force still holds: Images while Research identifies the lot. */
export function outcomeWaits(outcome: MatchOutcomeDto): ('research' | 'images')[] {
  return outcome.images.mode === 'waiting' ? ['images'] : []
}

/** The stages an outcome skips. */
export function skippedStages(outcome: MatchOutcomeDto | undefined) {
  if (!outcome) {
    return []
  }
  return LOT_STAGES.filter((stage) => outcome[stage].mode === 'skipped')
}

/** A refusal the app expects, such as media still preparing, rather than a failure. */
function refused(error: unknown) {
  return error instanceof ProcessingError || error instanceof CaptureError
}

/**
 * Reserves the lots' media for queueing in one ordered acquisition, or none when it can't be
 * reserved now: the stages then stay unqueued for Start, and the verdict or answer still stands.
 */
export async function lotsMedia(
  client: PoolClient,
  config: ProcessingConfig,
  snapshot: CaptureSnapshotDto,
  lotIds: readonly string[],
): Promise<ReadonlyMap<string, LockedMediaInputs>> {
  await prepareMediaTransaction(client)
  await client.query('SAVEPOINT match_media')
  try {
    const media = await reserveProcessingMedia(client, config, snapshot, lotIds)
    await client.query('RELEASE SAVEPOINT match_media')
    return media
  } catch (error) {
    if (!refused(error)) {
      throw error
    }
    await client.query('ROLLBACK TO SAVEPOINT match_media')
    return new Map()
  }
}

/**
 * Settles a request at once with no reads, as a local result that found nothing, for a decision
 * or question that needs no search: any search still in flight is discarded when it arrives.
 * Caller holds the capture and Match locks, in the request's transaction.
 */
export async function settleWithoutReads(
  client: PoolClient,
  config: ProcessingConfig,
  request: MatchRequest,
  notes: MatchResult['notes'] = [],
) {
  const result: MatchResult = {
    schema_version: 'bench-intake-match-result/1',
    lot_id: request.lot_id,
    generation: request.generation,
    target_context_id: config.targetContextId,
    searched: 'local_only',
    keys: [...request.keys],
    candidates: [],
    verdict: 'none',
    notes,
  }
  await recordSettlement(client, request, 'settled', result)
  return result
}

async function recordSettlement(
  client: PoolClient,
  request: MatchRequest,
  settlement: 'settled' | 'unavailable' | 'discarded',
  result?: MatchResult,
) {
  const bytes = result ? Buffer.from(canonicalRecord(result)) : null
  await executeDatabaseQuery(
    queryDatabase(client)
      .update(processingMatchSearches)
      .set({
        settlement,
        resultBytes: bytes,
        resultDigest: bytes ? sha256(bytes) : null,
        settledAt: new Date(),
      })
      .where(
        and(
          eq(processingMatchSearches.lotId, request.lot_id),
          eq(processingMatchSearches.generation, BigInt(request.generation)),
          // A generation settles once; a duplicate sweep's later result never replaces it.
          isNull(processingMatchSearches.settlement),
        ),
      ),
  )
}

async function updateRow(
  client: PoolClient,
  lotId: string,
  values: Partial<
    Pick<MatchRow, 'settledGeneration' | 'outcomeRevision' | 'state' | 'waits' | 'questionId'>
  >,
) {
  await executeDatabaseQuery(
    queryDatabase(client)
      .update(processingMatches)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(processingMatches.lotId, lotId)),
  )
}

/**
 * Settles one search: only while it is still the lot's latest request. Under the capture, media
 * and Match locks it records the verdict, opens or keeps the lot's question or outcome, queues
 * the stages the outcome runs and publishes, together. An older result is discarded.
 */
export async function settleInTransaction(
  client: PoolClient,
  config: ProcessingConfig,
  request: MatchRequest,
  result: MatchResult,
) {
  const peek = await captureInTransaction(client, config, request.batch_id, true)
  const capture = peek.snapshot.archived
    ? peek
    : await lockCaptureForInputs(client, config, request.batch_id)
  const snapshot = capture.snapshot
  const live = snapshot.lots.some((lot) => lot.id === request.lot_id && lot.retired !== true)
  const media =
    live && !snapshot.archived
      ? (await lotsMedia(client, config, snapshot, [request.lot_id])).get(request.lot_id)
      : undefined
  const row = await lockMatch(client, request.lot_id)
  const generation = BigInt(request.generation)
  if (!row || row.searchGeneration !== generation || row.settledGeneration >= generation) {
    await recordSettlement(client, request, 'discarded', result)
    return 'discarded' as const
  }
  const standing = await standingOf(client, row, snapshot)
  const step = nextStep(result, standing)
  const lotLabel = snapshot.lots.find((lot) => lot.id === request.lot_id)?.label ?? 'this lot'
  const covered = coveredOf(result)
  let outcomeRevision = row.outcomeRevision
  switch (step.kind) {
    case 'unavailable': {
      await updateRow(client, row.lotId, {
        settledGeneration: generation,
        state: 'unavailable',
        waits: [...LOT_STAGES],
      })
      await recordSettlement(client, request, 'unavailable', result)
      break
    }
    case 'keep_question': {
      await updateRow(client, row.lotId, {
        settledGeneration: generation,
        state: 'question',
        waits: [...LOT_STAGES],
      })
      await recordSettlement(client, request, 'settled', result)
      break
    }
    case 'question': {
      const question = matchQuestion(step.questionKind, lotLabel, result)
      const opened = await openMatchQuestion(client, row, question, generation)
      outcomeRevision = opened.revision
      await updateRow(client, row.lotId, {
        settledGeneration: generation,
        outcomeRevision,
        state: 'question',
        waits: [...LOT_STAGES],
        questionId: opened.id,
      })
      await recordSettlement(client, request, 'settled', result)
      break
    }
    case 'keep': {
      const kept = (await currentOutcome(client, row))!
      let outcome = kept.outcome
      const image = result.chosenPartImage
      if (
        standing.outcome?.chosen &&
        image &&
        image.pk === kept.targetPartPk &&
        (outcome.images.mode !== 'stock' || outcome.images.part_image === image.present)
      ) {
        outcome = await recordOutcome(client, row, {
          basis: kept.outcome.basis,
          modes: {
            research: kept.outcome.research,
            images: { stage: 'images', mode: 'stock', part_image: !image.present },
          },
          covered: kept.covered,
          generation: kept.generation,
          targetPartPk: image.pk,
        })
        outcomeRevision = BigInt(outcome.revision)
      }
      await updateRow(client, row.lotId, {
        settledGeneration: generation,
        outcomeRevision,
        state: outcomeState(outcome),
        waits: outcomeWaits(outcome),
      })
      await recordSettlement(client, request, 'settled', result)
      await settleOutcomeStages(
        client,
        config,
        snapshot,
        row.lotId,
        outcome,
        { ...row, settledGeneration: generation, outcomeRevision },
        media,
        true,
      )
      break
    }
    case 'identify': {
      const outcome = await recordOutcome(client, row, {
        basis: { kind: 'identify' },
        modes: IDENTIFY_MODES,
        covered,
        generation,
      })
      outcomeRevision = BigInt(outcome.revision)
      await closeQuestion(client, row, 'superseded')
      await updateRow(client, row.lotId, {
        settledGeneration: generation,
        outcomeRevision,
        state: 'identifying',
        waits: outcomeWaits(outcome),
        questionId: null,
      })
      await recordSettlement(client, request, 'settled', result)
      await settleOutcomeStages(
        client,
        config,
        snapshot,
        row.lotId,
        outcome,
        { ...row, outcomeRevision },
        media,
      )
      break
    }
    case 'clear': {
      // A clear verdict runs both stages in full.
      const outcome = await recordOutcome(client, row, {
        basis: { kind: 'clear' },
        modes: {
          research: { stage: 'research', mode: 'full' },
          images: { stage: 'images', mode: 'full' },
        },
        covered,
        generation,
      })
      outcomeRevision = BigInt(outcome.revision)
      await closeQuestion(client, row, 'superseded')
      await updateRow(client, row.lotId, {
        settledGeneration: generation,
        outcomeRevision,
        state: outcomeState(outcome),
        waits: outcomeWaits(outcome),
        questionId: null,
      })
      await recordSettlement(client, request, 'settled', result)
      await settleOutcomeStages(
        client,
        config,
        snapshot,
        row.lotId,
        outcome,
        { ...row, outcomeRevision },
        media,
      )
      break
    }
  }
  if (outcomeRevision !== row.outcomeRevision) {
    const current = await currentOutcome(client, { ...row, outcomeRevision })
    await tellOutcome(
      client,
      snapshot,
      row.lotId,
      row.outcomeRevision,
      outcomeRevision,
      skippedStages(current?.outcome),
    )
  }
  await appendEvent(client, capture.streamId, 'processing_changed', { batch_id: row.batchId })
  return step.kind
}

/**
 * The pending requests of this actor, target and context that are due: oldest first, a request
 * whose search failed only once its backoff has passed.
 */
async function pendingRequests(pool: Pool, config: ProcessingConfig, limit: number) {
  const rows = await pool.query<{
    lot_id: string
    generation: string
    request_bytes: Buffer
    request_digest: Buffer
  }>(
    `SELECT s.lot_id, s.generation::text AS generation, s.request_bytes, s.request_digest
     FROM public.processing_match_search s
     JOIN public.capture_batch b ON b.id=s.batch_id
     WHERE s.settlement IS NULL AND b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3
       AND (s.retry_after IS NULL OR s.retry_after <= now())
     ORDER BY s.requested_at, s.lot_id, s.generation
     LIMIT $4`,
    [config.actorId, config.targetId, config.targetContextId, limit],
  )
  return rows.rows
}

/**
 * Milliseconds until the earliest unsettled request of this actor, target and context is due: 0
 * when one is due now (or has no backoff), and undefined when none is unsettled.
 */
export async function nextRetryInMs(pool: Pool, config: ProcessingConfig) {
  const row = await pool.query<{ due_in_ms: number | null }>(
    `SELECT CEIL(EXTRACT(EPOCH FROM (MIN(COALESCE(s.retry_after, now())) - now())) * 1000)::float8
              AS due_in_ms
     FROM public.processing_match_search s
     JOIN public.capture_batch b ON b.id=s.batch_id
     WHERE s.settlement IS NULL AND b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3`,
    [config.actorId, config.targetId, config.targetContextId],
  )
  const dueInMs = row.rows[0]?.due_in_ms
  return dueInMs === null || dueInMs === undefined ? undefined : Math.max(0, dueInMs)
}

/** The longest a failed request waits before it is tried again. */
const MATCH_RETRY_MAX_SECONDS = 300

/** Puts a request whose search or settlement failed back, after a backoff that doubles. */
async function deferRequest(pool: Pool, lotId: string, generation: string) {
  await pool.query(
    `UPDATE public.processing_match_search
     SET attempts=attempts+1,
         retry_after=now() + make_interval(secs => least(power(2, attempts+1), $3))
     WHERE lot_id=$1 AND generation=$2 AND settlement IS NULL`,
    [lotId, generation, MATCH_RETRY_MAX_SECONDS],
  )
}

/** Discards a request a newer one has replaced, without reading anything for it. */
async function discardIfReplaced(pool: Pool, request: MatchRequest) {
  return transaction(pool, async (client) => {
    const row = await lockMatch(client, request.lot_id)
    if (row && row.searchGeneration === BigInt(request.generation)) {
      return false
    }
    await recordSettlement(client, request, 'discarded')
    return true
  })
}

/** At most this many requests settle per sweep, so one sweep stays bounded. */
export const MATCH_SWEEP_LIMIT = 10

/** One search request, by its lot and generation. */
export interface MatchRequestKey {
  lotId: string
  generation: string
}

/** What happened to one request in a sweep, reported as it happens. */
export type MatchOutcome =
  | (MatchRequestKey & { kind: 'settled' })
  | (MatchRequestKey & { kind: 'superseded' })
  | (MatchRequestKey & { kind: 'failed'; error: unknown })

/** A request's search or settlement failed, and then its backoff could not be saved. */
export class MatchDeferFailed extends IntakeError {
  readonly code = 'match_defer_failed'
}

/**
 * Settles the committed, unsettled search requests: each request's reads run outside any
 * transaction, then it settles only if it is still its lot's latest. A request committed before
 * a restart is found here, so nothing is lost between the commit and the read. Each attempted
 * request's outcome goes to `onOutcome` as it happens, so a pass that settles some and
 * fails others still reports each; a failure is reported before its backoff is saved, and a failed
 * backoff save ends the pass.
 */
export async function settlePendingSearches(
  pool: Pool,
  config: ProcessingConfig,
  search: MatchSearch,
  limit = MATCH_SWEEP_LIMIT,
  onOutcome: (outcome: MatchOutcome) => void = () => undefined,
) {
  const outcomes: string[] = []
  let failure: unknown
  for (const pending of await pendingRequests(pool, config, limit)) {
    const key = { lotId: pending.lot_id, generation: pending.generation }
    // A request that fails to settle waits out a backoff, so it never holds up the rest.
    try {
      if (!sha256(pending.request_bytes).equals(pending.request_digest)) {
        throw new Error('match_request_corrupt')
      }
      const request = decodeRequest(pending.request_bytes)
      if (await discardIfReplaced(pool, request)) {
        outcomes.push('discarded')
        onOutcome({ ...key, kind: 'superseded' })
        continue
      }
      const result = await search(request)
      const settled = await transaction(pool, (client) =>
        settleInTransaction(client, config, request, result),
      )
      outcomes.push(settled)
      // A newer request can replace this one while it searched; the transaction says which.
      // TODO(#702): a generation another sweep settled mid-pass also returns discarded here.
      onOutcome({ ...key, kind: settled === 'discarded' ? 'superseded' : 'settled' })
    } catch (error) {
      failure ??= error
      onOutcome({ ...key, kind: 'failed', error })
      await deferRequest(pool, pending.lot_id, pending.generation).catch((deferError: unknown) => {
        throw new MatchDeferFailed('match_defer_failed', {
          cause: new AggregateError([error, deferError], 'match_defer_failed'),
          context: { lot_id: pending.lot_id, generation: pending.generation },
        })
      })
    }
  }
  if (failure !== undefined) {
    throw failure
  }
  return outcomes
}

/**
 * The keys among `keys` whose request has left the pending set by any route, with how: a request
 * settled `discarded` was superseded, any other settlement settled it, and a row no longer stored
 * counts as settled with no recorded outcome. Read from storage, so a request another process
 * settled counts.
 */
export async function departedRequests(pool: Pool, keys: readonly MatchRequestKey[]) {
  if (keys.length === 0) {
    return []
  }
  const rows = await pool.query<{ lot_id: string; generation: string; settlement: string | null }>(
    `SELECT lot_id::text AS lot_id, generation::text AS generation, settlement
     FROM public.processing_match_search
     WHERE lot_id::text = ANY($1::text[])`,
    [keys.map((key) => key.lotId)],
  )
  const stored = new Map(
    rows.rows.map((row) => [`${row.lot_id}:${row.generation}`, row.settlement]),
  )
  const departed: Array<MatchRequestKey & { how: 'settled' | 'superseded' }> = []
  for (const key of keys) {
    const settlement = stored.get(`${key.lotId}:${key.generation}`)
    if (settlement === null) {
      continue
    }
    // A row no longer stored cannot be pending; it left without a recorded settlement.
    departed.push({ ...key, how: settlement === 'discarded' ? 'superseded' : 'settled' })
  }
  return departed
}
