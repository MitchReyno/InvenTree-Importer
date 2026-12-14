import { withDecoderAdmission } from './decoder-admission.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { sha256 } from '#/db/authority.ts'
import { transaction } from '#/db/database.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { type CaptureBinding } from '#/capture/model.ts'
import { prepareMediaTransaction } from './transaction.ts'
import { BlobCorruptError, BlobStore, lockBlob } from './blob-store.ts'
import { retainBlob } from './blob-reference.ts'
import { lockMediaRevision } from './commands.ts'
import { renderIsolated } from './decoder-runner.ts'
import { processMediaCommand } from './worker.ts'
import { discardLog, type EventLog } from '#/events/log.ts'
import {
  failureRun,
  keyedFailureRun,
  type FailureRun,
  type KeyedFailureRun,
} from '#/events/failure-run.ts'

/** A claim older than the decoder's outer watchdog plus grace was left by a killed worker. */
const CLAIM_EXPIRY_MS = 2 * 60 * 1000
/** Wait before attempt two, then three; a third interruption ends automatic retries. */
const BACKOFF_MS = [10 * 60 * 1000, 60 * 60 * 1000]
const MAX_ATTEMPTS = 3

export type BackfillOutcome = 'completed' | 'skipped_mismatch' | 'interrupted'

interface Candidate {
  id: string
  batch_id: string
  width: number
  height: number
  digest: string
}

interface Claim extends Candidate {
  attemptId: string
  attempt: number
}

export interface BackfillOptions {
  /** The clock for claims, expiry and backoff; tests step it past a backoff window. */
  now?: () => Date
  /** Test seam: runs after candidates are selected and before each claim. */
  beforeClaim?: () => Promise<void>
  /** Where a media command's failure is recorded with its cause. */
  log?: EventLog
  /** The backfill's failure runs, which the worker keeps across passes. */
  runs?: BackfillRuns
  /** Test seam: takes a decoder admission, as `withDecoderAdmission` does. */
  admit?: typeof withDecoderAdmission
}

// Previews in the worker's scope whose dimensions call for a rendition they lack, with no
// settled or live attempt, attempts remaining and no backoff pending. Sizes follow
// renditionDimensions(): a long edge above 320, 960 or 2048 pixels.
const ELIGIBLE = `
  FROM public.media_preview p
  JOIN public.capture_batch b ON b.id = p.batch_id
  WHERE b.actor_id = $1 AND b.target_id = $2 AND b.target_context_id = $3
    AND greatest(p.width, p.height) > 320
    AND (SELECT count(*) FROM public.media_preview_rendition r WHERE r.preview_id = p.id) <
        CASE WHEN greatest(p.width, p.height) > 2048 THEN 3
             WHEN greatest(p.width, p.height) > 960 THEN 2 ELSE 1 END
    AND NOT EXISTS (SELECT 1 FROM public.media_rendition_backfill a WHERE a.preview_id = p.id
                    AND a.outcome IN ('completed', 'skipped_mismatch', 'claimed'))
    AND (SELECT count(*) FROM public.media_rendition_backfill a WHERE a.preview_id = p.id) < ${MAX_ATTEMPTS}
    AND NOT EXISTS (SELECT 1 FROM public.media_rendition_backfill a WHERE a.preview_id = p.id
                    AND a.retry_after > $4)`

const COLUMNS = `p.id, p.batch_id, p.width, p.height, encode(p.blob_digest, 'hex') AS digest`

function scope(binding: CaptureBinding, now: Date) {
  return [binding.actorId, binding.targetId, binding.targetContextId, now]
}

async function lockPreview(client: PoolClient, previewId: string) {
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('bench-media-rendition/1:' || $1, 0))`,
    [previewId],
  )
}

/** Abandoned claims settle as interrupted with the backoff their attempt number earns. */
async function recoverAbandoned(pool: Pool, binding: CaptureBinding, now: Date) {
  await transaction(pool, async (client) => {
    await prepareMediaTransaction(client)
    await client.query(
      `UPDATE public.media_rendition_backfill a
       SET outcome = 'interrupted',
           retry_after = CASE a.attempt WHEN 1 THEN $5::timestamptz + make_interval(secs => $6)
                                        WHEN 2 THEN $5::timestamptz + make_interval(secs => $7) END
       FROM public.capture_batch b
       WHERE b.id = a.batch_id AND b.actor_id = $1 AND b.target_id = $2 AND b.target_context_id = $3
         AND a.outcome = 'claimed' AND a.claimed_at < $4`,
      [
        binding.actorId,
        binding.targetId,
        binding.targetContextId,
        new Date(now.getTime() - CLAIM_EXPIRY_MS),
        now,
        BACKOFF_MS[0] / 1000,
        BACKOFF_MS[1] / 1000,
      ],
    )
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
    await lockPreview(client, previewId)
    const rows = await client.query<Candidate>(`SELECT ${COLUMNS} ${ELIGIBLE} AND p.id = $5`, [
      ...scope(binding, now),
      previewId,
    ])
    const candidate = rows.rows[0]
    if (!candidate) {
      return null
    }
    const prior = await client.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM public.media_rendition_backfill WHERE preview_id = $1',
      [previewId],
    )
    const attempt = prior.rows[0].count + 1
    const attemptId = randomUUID()
    await client.query(
      `INSERT INTO public.media_rendition_backfill(id, batch_id, preview_id, attempt, outcome, owner_id, claimed_at)
       VALUES($1, $2, $3, $4, 'claimed', $5, $6)`,
      [attemptId, candidate.batch_id, previewId, attempt, ownerId, now],
    )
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
  const settled = await client.query(
    `UPDATE public.media_rendition_backfill SET outcome = $3, retry_after = $4
     WHERE id = $1 AND owner_id = $2 AND outcome = 'claimed'`,
    [held.attemptId, ownerId, outcome, retryAfter],
  )
  return settled.rowCount === 1
}

async function ownedClaim(client: PoolClient, held: Claim, ownerId: string) {
  const rows = await client.query(
    `SELECT 1 FROM public.media_rendition_backfill
     WHERE id = $1 AND owner_id = $2 AND outcome = 'claimed' FOR UPDATE`,
    [held.attemptId, ownerId],
  )
  return rows.rowCount === 1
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
    await lockPreview(client, held.id)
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
  options: BackfillOptions = {},
): Promise<BackfillOutcome | null> {
  const now = options.now ?? (() => new Date())
  const ownerId = randomUUID()
  const runs = options.runs ?? backfillRuns(options.log ?? discardLog())
  await recoverAbandoned(pool, binding, now())
  const candidates = await pool.query<Candidate>(
    `SELECT ${COLUMNS} ${ELIGIBLE} ORDER BY p.id LIMIT 10`,
    scope(binding, now()),
  )
  const admit = options.admit ?? withDecoderAdmission
  for (const candidate of candidates.rows) {
    await options.beforeClaim?.()
    // Only an admission that was granted recovers admission; a busy decoder leaves it failing.
    let admitted = false
    const outcome = await admit(image, 'backfill', null, async () => {
      admitted = true
      runs.admission.succeeded()
      // A failure once a preview is chosen is that preview's: only its own completion recovers it,
      // not a later pass that reads cleanly while it waits.
      const preview = { batch_id: candidate.batch_id, preview_id: candidate.id }
      let held
      try {
        held = await claim(pool, binding, candidate.id, ownerId, now())
      } catch (error) {
        runs.previews.failed(candidate.id, { ...preview, error })
        return 'interrupted' as const
      }
      if (!held) {
        return null
      }
      return run(pool, store, binding, image, held, ownerId, now, runs).catch((error: unknown) => {
        runs.previews.failed(held.id, { ...preview, error })
        return 'interrupted' as const
      })
    }).catch((error: unknown) => {
      if (admitted) {
        throw error
      }
      runs.admission.failed({ error })
      return 'interrupted' as const
    })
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
  now: () => Date,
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
      settled = await settleAlone(pool, held, ownerId, outcome, now())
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
    rendered = await renderIsolated(image, {
      version: 'media-renditions/1',
      digest: held.digest,
      bytes,
      width: held.width,
      height: held.height,
    })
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
    await lockPreview(client, held.id)
    if (!(await ownedClaim(client, held, ownerId))) {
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
      await client.query(
        `INSERT INTO public.media_preview_rendition(preview_id, batch_id, size, width, height, blob_digest)
         VALUES($1, $2, $3, $4, $5, $6) ON CONFLICT (preview_id, size) DO NOTHING`,
        [
          held.id,
          held.batch_id,
          item.size,
          item.width,
          item.height,
          Buffer.from(blob.digest, 'hex'),
        ],
      )
    }
    await settle(client, held, ownerId, 'completed', now())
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
  options: BackfillOptions = {},
): Promise<WorkerStep> {
  const log = options.log ?? discardLog()
  const runs = options.runs ?? backfillRuns(log)
  if (await processMediaCommand(pool, store, binding, image, { log })) {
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
