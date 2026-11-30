import { createHash, randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import type { Pool, PoolClient } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { agentSessions } from '#/agents/schema.ts'
import { processingAttempts, processingInputs, processingJobs } from '#/processing/schema.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { isSessionProfile } from '#/processing/session-policy.ts'
import { lotGroupOf } from '#/processing/lot-groups.ts'
import { decodeMediaInputs } from '#/media/inputs.ts'

export const capabilityDigest = (token: string) => createHash('sha256').update(token).digest()

const digest = capabilityDigest

/** Issues a fresh capability for one provider run; only its SHA-256 is stored. */
export async function issueSessionCapability(client: PoolClient, attemptId: string) {
  const token = randomBytes(32).toString('base64url')
  const updated = await executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({ capabilitySha256: digest(token) })
      .where(and(eq(agentSessions.attemptId, attemptId), eq(agentSessions.sessionState, 'running')))
      .returning({ attemptId: agentSessions.attemptId }),
  )
  if (updated.length !== 1) {
    throw new Error('session_not_running')
  }
  return token
}

/** Revoked at turn end, cancellation, interruption and worker start. */
export async function revokeSessionCapability(client: PoolClient, attemptId: string) {
  await executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({ capabilitySha256: null })
      .where(eq(agentSessions.attemptId, attemptId)),
  )
}

export type SessionPrincipal = NonNullable<Awaited<ReturnType<typeof resolveSessionCapability>>> & {
  /** Set when a lot group's principal acts as one of its lots. */
  lotScoped?: true
}

/** A capability names exactly one running session; anything else resolves to nothing. */
export async function resolveSessionCapability(pool: Pool | PoolClient, token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return undefined
  }
  const rows = await executeDatabaseQuery(
    queryDatabase(pool)
      .select({
        attemptId: agentSessions.attemptId,
        lineageId: agentSessions.sessionLineageId,
        jobId: processingJobs.id,
        batchId: processingJobs.batchId,
        subjectId: processingJobs.subjectId,
        stage: processingJobs.stage,
        profileId: processingAttempts.profileId,
        commandId: processingAttempts.commandId,
        inputId: processingAttempts.inputId,
        inputBytes: processingInputs.manifestBytes,
        inputDigest: processingInputs.manifestDigest,
      })
      .from(agentSessions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, agentSessions.attemptId))
      .innerJoin(processingJobs, eq(processingJobs.id, processingAttempts.jobId))
      .innerJoin(processingInputs, eq(processingInputs.id, processingAttempts.inputId))
      .where(
        and(
          eq(agentSessions.capabilitySha256, digest(token)),
          eq(agentSessions.sessionState, 'running'),
        ),
      ),
  )
  const row = rows[0]
  if (!row || rows.length !== 1 || !isSessionProfile(row.profileId)) {
    return undefined
  }
  // A lot group's session runs on its own lineage; every other session's lineage is its job.
  const group = await lotGroupOf(pool, row.attemptId)
  if (row.lineageId !== (group ? group.lineageId : row.jobId)) {
    return undefined
  }
  const lots = group ? await memberInputs(pool, row.attemptId) : undefined
  return {
    ...row,
    manifest: decodeSessionInput(row.inputBytes, row.inputDigest),
    ...(group ? { group, lots } : {}),
  }
}

/** A lot group's active lots, each with its own sealed input. */
async function memberInputs(pool: Pool | PoolClient, attemptId: string) {
  const rows = await pool.query<{
    job_id: string
    lot_id: string
    input_id: string
    manifest_bytes: Buffer
    manifest_digest: Buffer
  }>(
    `SELECT m.job_id, j.subject_id AS lot_id, m.input_id, i.manifest_bytes, i.manifest_digest
     FROM public.processing_attempt_lot m
     JOIN public.processing_job j ON j.id=m.job_id
     JOIN public.processing_input i ON i.id=m.input_id
     WHERE m.attempt_id=$1 AND m.state='active'
     ORDER BY m.joined_at, m.job_id`,
    [attemptId],
  )
  return rows.rows.map((member) => ({
    jobId: member.job_id,
    lotId: member.lot_id,
    inputId: member.input_id,
    inputBytes: member.manifest_bytes,
    inputDigest: member.manifest_digest,
    manifest: decodeSessionInput(member.manifest_bytes, member.manifest_digest),
  }))
}

/**
 * A lot group's principal as one of its lots: that lot's job, subject and sealed input, so every
 * per-lot check (scope, citations, Match, pins) reads the lot's own. Undefined for a lot the group
 * doesn't hold now; any other principal is returned as it is.
 */
export function principalForLot(
  principal: SessionPrincipal,
  lotId: string | null | undefined,
): SessionPrincipal | undefined {
  if (!principal.group) {
    return principal
  }
  const lot = principal.lots?.find((member) => member.lotId === lotId)
  if (!lot) {
    return undefined
  }
  return {
    ...principal,
    // The lot's own lineage carries its items: evidence notices, identity work and citations.
    lineageId: lot.jobId,
    jobId: lot.jobId,
    subjectId: lot.lotId,
    inputId: lot.inputId,
    inputBytes: lot.inputBytes,
    inputDigest: lot.inputDigest,
    manifest: lot.manifest,
    lotScoped: true as const,
  }
}

/** The group lot whose sealed media scope holds an evidence version, for evidence tools. */
export function lotForVersion(principal: SessionPrincipal, versionIds: readonly string[]) {
  return principal.lots?.find((lot) => {
    const media = decodeMediaInputs(
      Buffer.from(lot.manifest.media.manifest, 'utf8'),
      Buffer.from(lot.manifest.media.sha256, 'hex'),
    )
    const scope = new Set(media.versions.map((version) => version.versionId))
    return versionIds.every((versionId) => scope.has(versionId))
  })?.lotId
}
