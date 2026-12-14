import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { and, eq, sql } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase, transaction } from '#/db/database.ts'
import { appendEvent } from '#/db/authority.ts'
import { captureBatches } from '#/capture/schema.ts'
import { captureInTransaction } from '#/capture/repository.ts'
import { CaptureError } from '#/capture/model.ts'
import { lockBatchMediaInputs } from '#/media/locked-inputs.ts'
import { readyUnobservedOriginals } from './examine-evidence.ts'
import { readAgentSettings } from '#/agents/settings.ts'
import { resolveSelection } from '#/agents/resolve-selection.ts'
import { appendSessionInbox } from '#/agents/tools/inbox.ts'
import type { ProcessingConfig } from './attempts.ts'
import { processingJobs } from './schema.ts'
import { ProcessingError } from './model.ts'
import { createSessionAttempt } from './session-attempts.ts'
import { DRAINED_PROFILE, drainFenceSet, drainFenced } from '#/agents/vm-drain.ts'
import { configuredInputVersion } from './stage-policy.ts'
import { isSessionProfile, type SessionProfileId } from './session-policy.ts'
import { instructNewSession } from '#/agents/instructions.ts'
import type { EventLog } from '#/events/log.ts'

/** Failures that repeat until the batch's evidence changes. */
const PERMANENT_CODES = new Set(['media_input_capacity', 'processing_input_capacity'])

/** Evidence must have stopped becoming ready for this long before the lead session looks. */
export const EXAMINE_QUIET_PERIOD_MS = 20_000

interface Candidate {
  batch_id: string
  stream_id: string
  lead_job_id: string | null
  /** Changes when evidence becomes ready, or the batch, its media or the agent settings change, so a skipped batch retries. */
  signature: string
}

/**
 * Batches in this worker's account whose ready, present originals are not yet covered by an
 * evidence observation or an evidence notice, once no evidence has become ready for the quiet
 * period. Removed evidence never wakes the lead. With `leadless` false, only batches that
 * already have a lead: a drained profile forms none, so those can't crowd out the notices.
 */
async function candidates(
  pool: Pool,
  config: ProcessingConfig,
  quietMs: number,
  skipped: ReadonlyMap<string, string>,
  leadless: boolean,
) {
  // Skipped batches are filtered before the limit, so they cannot crowd out the others.
  const keys = [...skipped].map(([batchId, signature]) => `${batchId}|${signature}`)
  const rows = await pool.query<Candidate>(
    `WITH candidate AS (SELECT b.id AS batch_id, b.stream_id, b.updated_at,
       (SELECT j.id FROM public.processing_job j WHERE j.batch_id=b.id AND j.stage='examine') AS lead_job_id,
       (SELECT count(*)::text || ':' || coalesce(max(r.created_at)::text,'') FROM public.media_version v
         JOIN public.media_decode_command c ON c.version_id=v.id AND c.derivation_id IS NULL
         JOIN public.media_decode_result r ON r.command_id=c.id
         WHERE v.batch_id=b.id)
         -- Note and capture edits change it too, so trimming an oversized note retries the batch.
         || ':' || b.revision::text || ':'
         || coalesce((SELECT mb.revision::text FROM public.media_batch mb WHERE mb.batch_id=b.id),'')
         -- Settings sealed into the lead input too: shortening the style retries an oversized batch.
         || ':' || coalesce((SELECT s.revision::text FROM public.agent_settings s
           WHERE s.actor_id=$1 AND s.target_id=$2 AND s.target_context_id=$3),'')
         AS signature
     FROM public.capture_batch b
     WHERE b.actor_id=$1 AND b.target_id=$2 AND b.target_context_id=$3 AND NOT b.archived
       AND EXISTS (SELECT 1 ${readyUnobservedOriginals} AND v.batch_id=b.id
           AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox i
             JOIN public.processing_job lj ON lj.id=i.session_lineage_id AND lj.stage='examine'
             WHERE lj.batch_id=b.id AND i.kind='evidence' AND i.payload->>'version_id'=v.id::text)
           AND NOT EXISTS (SELECT 1 FROM public.media_command_pin p
             JOIN public.processing_attempt a ON a.command_id=p.command_id
             JOIN public.processing_job lj ON lj.id=a.job_id AND lj.stage='examine'
             WHERE lj.batch_id=b.id AND p.version_id=v.id))
       AND (SELECT max(r.created_at) FROM public.media_version v
         JOIN public.media_decode_command c ON c.version_id=v.id AND c.derivation_id IS NULL
         JOIN public.media_decode_result r ON r.command_id=c.id
         WHERE v.batch_id=b.id) <= now() - make_interval(secs => $4::double precision / 1000))
     SELECT batch_id, stream_id, lead_job_id, signature FROM candidate
     WHERE NOT (batch_id::text || '|' || signature = ANY($5::text[]))
       AND ($6::boolean OR lead_job_id IS NOT NULL)
     ORDER BY updated_at, batch_id
     LIMIT 50`,
    [config.actorId, config.targetId, config.targetContextId, quietMs, keys, leadless],
  )
  return rows.rows
}

async function uncoveredVersions(
  pool: Pool | import('pg').PoolClient,
  batchId: string,
  leadJobId: string,
) {
  const rows = await pool.query<{ evidence_id: string; version_id: string }>(
    `SELECT v.evidence_id, v.id AS version_id ${readyUnobservedOriginals} AND v.batch_id=$1
       AND NOT EXISTS (SELECT 1 FROM public.agent_session_inbox i
         WHERE i.session_lineage_id=$2 AND i.kind='evidence' AND i.payload->>'version_id'=v.id::text)
       -- Evidence pinned for any of the lead job's attempts was in its opening manifest.
       AND NOT EXISTS (SELECT 1 FROM public.media_command_pin p
         JOIN public.processing_attempt a ON a.command_id=p.command_id
         WHERE a.job_id=$2 AND p.version_id=v.id)
     ORDER BY v.created_at, v.id`,
    [batchId, leadJobId],
  )
  return rows.rows
}

/**
 * One sweep of the Examine trigger, on the `agent_writer` pool. A batch with no lead job gets one
 * (the partial unique index keeps it single); an existing lead session gets an evidence notice
 * per new ready original, and the session wake sweep resumes it. Each batch has its own
 * transaction, so publication stays last.
 */
export async function triggerExamine(
  pool: Pool,
  config: ProcessingConfig,
  {
    log,
    quietMs = EXAMINE_QUIET_PERIOD_MS,
    skipped = new Map<string, string>(),
    retrying = new Set<string>(),
  }: {
    log: EventLog
    quietMs?: number
    /** Batches that failed, by evidence signature; the worker keeps one map across sweeps. */
    skipped?: Map<string, string>
    /** Batches whose last sweep failed and will be retried; the worker keeps one set too. */
    retrying?: Set<string>
  },
) {
  const profileId = config.profileId
  if (!profileId || !isSessionProfile(profileId)) {
    return { created: [] as string[], notified: [] as string[], failed: [] as string[] }
  }
  const created: string[] = []
  const notified: string[] = []
  const failed: string[] = []
  // A filter only: each new lead still checks the fence under its lock below.
  const drained = profileId === DRAINED_PROFILE && (await drainFenceSet(pool, config.actorId))
  for (const candidate of await candidates(pool, config, quietMs, skipped, !drained)) {
    // 'waiting' is a batch whose lead can't start yet: it is neither done nor failed.
    const swept = await transaction(pool, async (client): Promise<'done' | 'waiting'> => {
      const capture = await captureInTransaction(client, config, candidate.batch_id, true)
      if (capture.snapshot.archived) {
        return 'waiting'
      }
      const existing = await executeDatabaseQuery(
        queryDatabase(client)
          .select({ id: processingJobs.id })
          .from(processingJobs)
          .where(
            and(
              eq(processingJobs.batchId, candidate.batch_id),
              sql`${processingJobs.stage}='examine'`,
            ),
          )
          .for('update'),
      )
      if (existing[0]) {
        // TODO(#819): finding no notices left to post still counts as the retry's recovery.
        for (const version of await uncoveredVersions(client, candidate.batch_id, existing[0].id)) {
          await appendSessionInbox(
            client,
            {
              binding: config,
              batchId: candidate.batch_id,
              lineageId: existing[0].id,
              actorId: null,
              idempotencyKey: version.version_id,
              kind: 'evidence',
              payload: { evidence_id: version.evidence_id, version_id: version.version_id },
            },
            { publish: false },
          )
          notified.push(version.version_id)
        }
      } else {
        // A drained profile forms no new lead; the batch waits for the switched profile.
        if (await drainFenced(client, config.actorId, profileId)) {
          return 'waiting'
        }
        // No provider resolves: the lead session waits until the operator turns one on. The
        // read that decided is the one the attempt seals.
        const settings =
          profileId === 'synthetic-session/1' ? undefined : await readAgentSettings(client, config)
        if (settings && !resolveSelection(settings, 'examine')) {
          return 'waiting'
        }
        const media = await lockBatchMediaInputs(client, config, candidate.batch_id)
        if (!media.versions.length) {
          return 'waiting'
        }
        const jobId = randomUUID()
        const attempt = await createSessionAttempt(
          client,
          config,
          profileId as SessionProfileId,
          capture.snapshot,
          { id: jobId, subject_id: null, stage: 'examine' },
          '1',
          media,
          null,
          // A new lead seals the configuration's version; its batch then follows the lead's.
          { lockSettings: false, settings, inputVersion: configuredInputVersion(config) },
        )
        await executeDatabaseQuery(
          queryDatabase(client).insert(processingJobs).values({
            id: jobId,
            batchId: candidate.batch_id,
            subjectId: null,
            stage: 'examine',
            currentAttemptId: attempt.attemptId,
            state: 'queued',
          }),
        )
        await instructNewSession(client, config, candidate.batch_id, jobId)
        created.push(jobId)
      }
      const streams = await executeDatabaseQuery(
        queryDatabase(client)
          .select({ streamId: captureBatches.streamId })
          .from(captureBatches)
          .where(eq(captureBatches.id, candidate.batch_id)),
      )
      await appendEvent(client, streams[0].streamId, 'processing_changed', {
        batch_id: candidate.batch_id,
      })
      return 'done'
    }).then(
      (outcome) => outcome === 'done',
      (error: unknown) => {
        // A concurrent sweep created the lead job first; the next sweep sees it.
        if ((error as { code?: string }).code === '23505') {
          return true
        }
        // One batch never stops the others. A batch that cannot fit (too much evidence for one
        // lead input) is skipped until its evidence changes; anything else is retried next sweep.
        const code =
          error instanceof CaptureError || error instanceof ProcessingError ? error.code : undefined
        failed.push(candidate.batch_id)
        if (code && PERMANENT_CODES.has(code)) {
          skipped.set(candidate.batch_id, candidate.signature)
          retrying.delete(candidate.batch_id)
          log.write('examine_trigger_skipped', { batch_id: candidate.batch_id, error })
        } else if (!retrying.has(candidate.batch_id)) {
          retrying.add(candidate.batch_id)
          log.write('examine_trigger_retrying', { batch_id: candidate.batch_id, error })
        }
        return false
      },
    )
    if (swept && retrying.delete(candidate.batch_id)) {
      log.write('examine_trigger_recovered', { batch_id: candidate.batch_id })
    }
  }
  return { created, notified, failed }
}
