import type { Clock } from '#/time/clock.ts'
import { withDecoderAdmission } from './decoder-admission.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { sha256 } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { type CaptureBinding } from '#/capture/model.ts'
import { prepareMediaTransaction } from './transaction.ts'
import { BACKOFF_MS, CLAIM_EXPIRY_MS, MAX_ATTEMPTS } from './rendition-backfill-policy.ts'
import {
  countPreviewBackfills,
  insertBackfillClaim,
  interruptAbandonedBackfills,
  lockOwnedBackfillClaim,
  lockRenditionBackfillPreview,
  selectEligiblePreview,
  selectEligiblePreviews,
  settleBackfillClaim,
  type BackfillCandidate,
} from './rendition-backfill.repository.ts'
import { insertRenditionIfAbsent } from './previews.repository.ts'
import { BlobCorruptError, BlobStore } from './blob-store.service.ts'
import { lockBlob } from './blob-locks.service.ts'
import { retainBlob } from './blob-reference.service.ts'
import { lockMediaRevision } from './batches.service.ts'
import { renderIsolated } from './decoder-runner.ts'
import { processMediaCommand } from './worker.service.ts'
import type { EventLog } from '#/events/log.ts'
import {
  failureRun,
  keyedFailureRun,
  type FailureRun,
  type KeyedFailureRun,
} from '#/events/failure-run.ts'

export type BackfillOutcome = 'completed' | 'skipped_mismatch' | 'interrupted'

/** Previews a pass reads; each is claimed and rendered in turn. */
const CANDIDATES_PER_PASS = 10

interface Claim extends BackfillCandidate {
  attemptId: string
  attempt: number
}

export interface BackfillOptions {
  /** `wallNow` dates claims, expiry and backoff; tests step it past a backoff window. */
  clock: Pick<Clock, 'wallNow' | 'epochMs' | 'now'>
  /** Test seam: runs after candidates are selected and before each claim. */
  beforeClaim?: () => Promise<void>
  /** Where a media command's failure is recorded with its cause. */
  log: EventLog
  /** The backfill's failure runs, which the worker keeps across passes. */
  runs?: BackfillRuns
  /** Test seam: takes a decoder admission, as `withDecoderAdmission` does. */
  admit?: typeof withDecoderAdmission
}

/** Abandoned claims settle as interrupted with the backoff their attempt number earns. */
async function recoverAbandoned(pool: Pool, binding: CaptureBinding, now: Date) {
  await transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    await interruptAbandonedBackfills(client, binding, {
      claimedBefore: new Date(now.getTime() - CLAIM_EXPIRY_MS),
      outcome: 'interrupted',
      retryAfter: [
        new Date(now.getTime() + BACKOFF_MS[0]),
        new Date(now.getTime() + BACKOFF_MS[1]),
      ],
    })
  })
}

/** Serialized per preview: eligibility is rechecked under the lock before the claim inserts. */
async function claim(
  pool: Pool,
  binding: CaptureBinding,
  previewId: string,
  ownerId: string,
  now: Date,
): Promise<Claim | null> {
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    await lockRenditionBackfillPreview(client, previewId)
    const candidate = await selectEligiblePreview(client, binding, now, previewId)
    if (!candidate) {
      return null
    }
    const attempt = (await countPreviewBackfills(client, previewId)) + 1
    const attemptId = randomUUID()
    await insertBackfillClaim(client, {
      id: attemptId,
      batchId: candidate.batch_id,
      previewId,
      attempt,
      outcome: 'claimed',
      ownerId,
      claimedAt: now,
    })
    return { ...candidate, attemptId, attempt }
  })
}

/** Settles only an attempt this owner still holds; a recovered or stale claim stays as it is. */
async function settle(
  client: PoolClient,
  held: Claim,
  ownerId: string,
  outcome: BackfillOutcome,
  now: Date,
) {
  const retryAfter =
    outcome === 'interrupted' && held.attempt < MAX_ATTEMPTS
      ? new Date(now.getTime() + BACKOFF_MS[held.attempt - 1])
      : null
  const settled = await settleBackfillClaim(client, held.attemptId, ownerId, outcome, retryAfter)
  return settled.rowCount === 1
}

async function settleAlone(
  pool: Pool,
  held: Claim,
  ownerId: string,
  outcome: BackfillOutcome,
  now: Date,
) {
  return transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    await lockRenditionBackfillPreview(client, held.id)
    return settle(client, held, ownerId, outcome, now)
  })
}

/**
 * Upgrades one retained page that lacks the renditions its dimensions call for, rendering them
 * from its retained PNG inside the bounded decoder. Returns the outcome, or null when no page in
 * scope needs work. It never writes a version, preview, decode command or decode result.
 */
export async function backfillRenditions(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  image: string,
  options: BackfillOptions,
): Promise<BackfillOutcome | null> {
  const ownerId = randomUUID()
  const runs = options.runs ?? backfillRuns(options.log)
  await recoverAbandoned(pool, binding, options.clock.wallNow())
  const candidates = await selectEligiblePreviews(
    pool,
    binding,
    options.clock.wallNow(),
    CANDIDATES_PER_PASS,
  )
  const admit = options.admit ?? withDecoderAdmission
  for (const candidate of candidates) {
    await options.beforeClaim?.()
    // Only an admission that was granted recovers admission; a busy decoder leaves it failing.
    let admitted = false

    const work = async () => {
      admitted = true
      runs.admission.succeeded()
      // A failure once a preview is chosen is that preview's: only its own completion recovers it,
      // not a later pass that reads cleanly while it waits.
      const preview = { batch_id: candidate.batch_id, preview_id: candidate.id }
      let held
      try {
        held = await claim(pool, binding, candidate.id, ownerId, options.clock.wallNow())
      } catch (error) {
        runs.previews.failed(candidate.id, { ...preview, error })
        return 'interrupted' as const
      }
      if (!held) {
        return null
      }
      return run(pool, store, binding, image, held, ownerId, options.clock, runs).catch(
        (error: unknown) => {
          runs.previews.failed(held.id, { ...preview, error })
          return 'interrupted' as const
        },
      )
    }

    const outcome = await admit(image, 'backfill', null, work, options.clock).catch(
      (error: unknown) => {
        if (admitted) {
          throw error
        }
        runs.admission.failed({ error })
        return 'interrupted' as const
      },
    )
    if (outcome) {
      return outcome
    }
  }
  return null
}

/** The backfill's failure runs: a pass's reads, decoder admission, and each chosen preview's work. */
export interface BackfillRuns {
  pass: FailureRun<'rendition_backfill_failed', 'rendition_backfill_resumed'>
  admission: FailureRun<
    'rendition_backfill_admission_failed',
    'rendition_backfill_admission_recovered'
  >
  previews: KeyedFailureRun<'rendition_backfill_interrupted', 'rendition_backfill_recovered'>
  log: EventLog
}

export function backfillRuns(log: EventLog): BackfillRuns {
  return {
    pass: failureRun(log, {
      failed: 'rendition_backfill_failed',
      recovered: 'rendition_backfill_resumed',
    }),
    admission: failureRun(log, {
      failed: 'rendition_backfill_admission_failed',
      recovered: 'rendition_backfill_admission_recovered',
    }),
    previews: keyedFailureRun(log, {
      failed: 'rendition_backfill_interrupted',
      recovered: 'rendition_backfill_recovered',
    }),
    log,
  }
}

async function run(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  image: string,
  held: Claim,
  ownerId: string,
  clock: Pick<Clock, 'wallNow' | 'epochMs'>,
  runs: BackfillRuns,
): Promise<BackfillOutcome> {
  const preview = { batch_id: held.batch_id, preview_id: held.id }

  /**
   * Ends an attempt that publishes nothing. The settlement comes first, so the attempt writes at
   * most one failure record, carrying its cause and any settlement failure, and a skip is logged
   * and its key forgotten only once committed.
   */
  async function end(outcome: 'interrupted' | 'skipped_mismatch', cause?: unknown) {
    let settled
    try {
      settled = await settleAlone(pool, held, ownerId, outcome, clock.wallNow())
    } catch (settleError) {
      const error =
        cause === undefined
          ? settleError
          : new AggregateError([cause, settleError], 'rendition_backfill_interrupted')
      runs.previews.failed(held.id, { ...preview, error })
      return 'interrupted' as const
    }
    if (outcome === 'interrupted') {
      // The attempt failed whether or not its claim was still held.
      runs.previews.failed(held.id, { ...preview, error: cause })
      return outcome
    }
    if (!settled) {
      // A claim lost meanwhile settles nothing; its new owner decides.
      return 'interrupted' as const
    }
    if (cause !== undefined) {
      runs.log.write('rendition_backfill_skipped', { ...preview, error: cause })
    }
    runs.previews.gone(held.id)
    return outcome
  }

  let bytes: Buffer
  try {
    bytes = await store.read(held.digest)
  } catch (error) {
    // Corrupt bytes are permanent; any other read failure may be an outage and is retried.
    return end(error instanceof BlobCorruptError ? 'skipped_mismatch' : 'interrupted', error)
  }
  let rendered
  try {
    rendered = await renderIsolated(
      image,
      {
        version: 'media-renditions/1',
        digest: held.digest,
        bytes,
        width: held.width,
        height: held.height,
      },
      { clock },
    )
  } catch (error) {
    return end('interrupted', error)
  }
  if (rendered.state !== 'ready') {
    return end('skipped_mismatch')
  }
  const renditions = rendered.renditions
  const outcome = await transaction(pool, async (client): Promise<BackfillOutcome> => {
    await prepareMediaTransaction(client)
    await captureInTransaction(client, binding, held.batch_id)
    await lockMediaRevision(client, held.batch_id)
    await lockRenditionBackfillPreview(client, held.id)
    if ((await lockOwnedBackfillClaim(client, held.attemptId, ownerId)).rowCount !== 1) {
      // Recovered as abandoned meanwhile: publish nothing and leave the newer state alone.
      return 'interrupted'
    }
    const digests = renditions.map((item) => sha256(item.bytes).toString('hex'))
    for (const digest of [...new Set(digests)].sort()) {
      await lockBlob(client, digest)
    }
    for (const item of renditions) {
      const blob = await store.publish(client, item.bytes)
      await retainBlob(client, blob)
      await insertRenditionIfAbsent(client, {
        previewId: held.id,
        batchId: held.batch_id,
        size: item.size,
        width: item.width,
        height: item.height,
        blobDigest: Buffer.from(blob.digest, 'hex'),
      })
    }
    await settle(client, held, ownerId, 'completed', clock.wallNow())
    return 'completed'
  })
  if (outcome === 'completed') {
    runs.previews.succeeded(held.id, preview)
  }
  return outcome
}

export type WorkerStep = 'decoded' | BackfillOutcome | 'idle'

/**
 * One pass of the media worker. A waiting decode always runs first, so an upload waits behind at
 * most the one page backfill already in flight.
 */
export async function mediaWorkerStep(
  pool: Pool,
  store: BlobStore,
  binding: CaptureBinding,
  image: string,
  options: BackfillOptions,
): Promise<WorkerStep> {
  const log = options.log
  const runs = options.runs ?? backfillRuns(log)
  if (await processMediaCommand(pool, store, binding, image, { log, clock: options.clock })) {
    return 'decoded'
  }
  // A failing backfill never stops decoding; a decode failure still stops the worker, as before.
  const outcome = await backfillRenditions(pool, store, binding, image, { ...options, runs }).then(
    (result) => {
      runs.pass.succeeded()
      return result
    },
    (error: unknown) => {
      runs.pass.failed({ error })
      return 'interrupted' as const
    },
  )
  return outcome ?? 'idle'
}

/** Drain successful work immediately and pause when idle or after a backfill failure. */
export function pauseAfter(step: WorkerStep) {
  return step === 'idle' || step === 'interrupted'
}
