import type { Pool, PoolClient } from 'pg'
import { and, eq, inArray } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  executorOperations,
  partIdentities,
  partTransfers,
  recordIdentities,
  type RecordIdentityKind,
} from './schema.ts'

/** One run's claim on a lot, Part, draft or upload, as reservation wrote it. */
export interface ClaimRow {
  targetId: string
  originalKey: string
  runId: string
  operationKey: string
  /** The run whose claim this one follows, or null for the first claim on its key. */
  replacesRunId: string | null
}

/** The part of a source that keys its claims. */
export interface ClaimSource {
  targetId: string
  originalSourceKey: string
}

export interface LotClaimRow extends ClaimRow {
  contributionKey: string
}

export interface PartClaimRow extends ClaimRow {
  partSubjectId: string
  specDigest: Buffer
}

export interface RecordClaimRow extends ClaimRow {
  draftId: string
  kind: RecordIdentityKind
  specDigest: Buffer
}

export type UploadClaimRow = typeof partTransfers.$inferSelect

/** A lot is claimed across its whole target, whichever source it came from. */
export function selectLotClaims(
  client: Pool | PoolClient,
  targetId: string,
  contributionKeys: readonly string[],
): Promise<LotClaimRow[]> {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        targetId: executorOperations.targetId,
        originalKey: executorOperations.originalKey,
        contributionKey: executorOperations.contributionKey,
        runId: executorOperations.runId,
        operationKey: executorOperations.operationKey,
        replacesRunId: executorOperations.replacesRunId,
      })
      .from(executorOperations)
      .where(
        and(
          eq(executorOperations.targetId, targetId),
          inArray(executorOperations.contributionKey, [...contributionKeys]),
        ),
      ),
  )
}

export function selectPartClaims(
  client: Pool | PoolClient,
  source: ClaimSource,
  subjectIds: readonly string[],
): Promise<PartClaimRow[]> {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(partIdentities)
      .where(
        and(
          eq(partIdentities.targetId, source.targetId),
          eq(partIdentities.originalKey, source.originalSourceKey),
          inArray(partIdentities.partSubjectId, [...subjectIds]),
        ),
      ),
  )
}

export function selectRecordClaims(
  client: Pool | PoolClient,
  source: ClaimSource,
  draftIds: readonly string[],
): Promise<RecordClaimRow[]> {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(recordIdentities)
      .where(
        and(
          eq(recordIdentities.targetId, source.targetId),
          eq(recordIdentities.originalKey, source.originalSourceKey),
          inArray(recordIdentities.draftId, [...draftIds]),
        ),
      ),
  )
}

/** Every claim to a record of one kind that a source's drafts made, such as its purchase orders. */
export function selectRecordClaimsOfKind(
  client: Pool | PoolClient,
  source: ClaimSource,
  kind: RecordIdentityKind,
): Promise<RecordClaimRow[]> {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(recordIdentities)
      .where(
        and(
          eq(recordIdentities.targetId, source.targetId),
          eq(recordIdentities.originalKey, source.originalSourceKey),
          eq(recordIdentities.kind, kind),
        ),
      ),
  )
}

/** Every claim to upload one file, to whichever Part. */
export function selectUploadClaims(
  client: Pool | PoolClient,
  source: ClaimSource,
  blobDigest: string,
): Promise<UploadClaimRow[]> {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(partTransfers)
      .where(
        and(
          eq(partTransfers.targetId, source.targetId),
          eq(partTransfers.originalKey, source.originalSourceKey),
          eq(partTransfers.blobDigest, Buffer.from(blobDigest, 'hex')),
        ),
      ),
  )
}
