import type { PoolClient } from 'pg'
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  mediaAttachmentSelections,
  mediaBlobs,
  mediaGroupHistory,
  mediaGroups,
  mediaLinks,
  mediaMemberships,
  mediaVersions,
} from './schema.ts'

export function selectGroups(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ id: mediaGroups.id, label: mediaGroups.label })
      .from(mediaGroups)
      .where(eq(mediaGroups.batchId, batchId))
      .orderBy(asc(mediaGroups.id)),
  )
}

/** Each group's newest history row. */
export function selectLatestGroupHistory(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([mediaGroupHistory.groupId])
      .from(mediaGroupHistory)
      .where(eq(mediaGroupHistory.batchId, batchId))
      .orderBy(asc(mediaGroupHistory.groupId), desc(mediaGroupHistory.revision)),
  )
}

export function insertGroupHistory(client: PoolClient, row: typeof mediaGroupHistory.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaGroupHistory).values(row))
}

export function insertAttachmentSelection(
  client: PoolClient,
  selection: typeof mediaAttachmentSelections.$inferInsert,
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(mediaAttachmentSelections).values(selection),
  )
}

/** Each item's newest membership row. */
export function selectLatestMemberships(
  client: PoolClient,
  batchId: string,
  evidenceIds: string[],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([mediaMemberships.evidenceId], {
        evidenceId: mediaMemberships.evidenceId,
        groupId: mediaMemberships.groupId,
      })
      .from(mediaMemberships)
      .where(
        and(
          eq(mediaMemberships.batchId, batchId),
          inArray(mediaMemberships.evidenceId, evidenceIds),
        ),
      )
      .orderBy(asc(mediaMemberships.evidenceId), desc(mediaMemberships.revision)),
  )
}

export function insertMembership(client: PoolClient, row: typeof mediaMemberships.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaMemberships).values(row))
}

export function countGroups(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ count: count() })
      .from(mediaGroups)
      .where(eq(mediaGroups.batchId, batchId)),
  )
}

export function insertGroup(client: PoolClient, group: typeof mediaGroups.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaGroups).values(group))
}

export function insertLink(client: PoolClient, link: typeof mediaLinks.$inferInsert) {
  return executeDatabaseQuery(queryDatabase(client).insert(mediaLinks).values(link))
}

/** Each item's newest membership row, removed items included. */
export function selectBatchLatestMemberships(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([mediaMemberships.evidenceId], {
        evidenceId: mediaMemberships.evidenceId,
        groupId: mediaMemberships.groupId,
      })
      .from(mediaMemberships)
      .where(eq(mediaMemberships.batchId, batchId))
      .orderBy(asc(mediaMemberships.evidenceId), desc(mediaMemberships.revision)),
  )
}

export function selectMembershipRows(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([mediaMemberships.evidenceId], {
        evidence_id: mediaMemberships.evidenceId,
        group_id: mediaMemberships.groupId,
      })
      .from(mediaMemberships)
      .where(eq(mediaMemberships.batchId, batchId))
      .orderBy(asc(mediaMemberships.evidenceId), desc(mediaMemberships.revision)),
  )
}

export function selectLatestLinks(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([mediaLinks.evidenceId, mediaLinks.subjectId], {
        evidence_id: mediaLinks.evidenceId,
        subject_id: mediaLinks.subjectId,
        linked: mediaLinks.linked,
      })
      .from(mediaLinks)
      .where(eq(mediaLinks.batchId, batchId))
      .orderBy(asc(mediaLinks.evidenceId), asc(mediaLinks.subjectId), desc(mediaLinks.revision)),
  )
}

export function selectLatestAttachmentSelections(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([mediaAttachmentSelections.subjectId], {
        id: mediaAttachmentSelections.id,
        subject_id: mediaAttachmentSelections.subjectId,
        mode: mediaAttachmentSelections.mode,
        version_id: mediaAttachmentSelections.versionId,
        destination: mediaAttachmentSelections.destination,
      })
      .from(mediaAttachmentSelections)
      .where(eq(mediaAttachmentSelections.batchId, batchId))
      .orderBy(asc(mediaAttachmentSelections.subjectId), desc(mediaAttachmentSelections.revision)),
  )
}

/** What each Part or lot last chose as its attachment, with the digest of the file, if any. */
export function selectChosenFileDigests(client: PoolClient, batchId: string) {
  const sources = alias(mediaVersions, 'source')
  return executeDatabaseQuery(
    queryDatabase(client)
      .selectDistinctOn([mediaAttachmentSelections.subjectId], {
        subjectId: mediaAttachmentSelections.subjectId,
        mode: mediaAttachmentSelections.mode,
        destination: mediaAttachmentSelections.destination,
        versionId: mediaVersions.id,
        kind: mediaVersions.kind,
        mediaType: mediaVersions.mediaType,
        digest: mediaVersions.blobDigest,
        sourceId: sources.id,
        sourceDigest: sources.blobDigest,
        sourceSize: mediaBlobs.byteSize,
      })
      .from(mediaAttachmentSelections)
      .leftJoin(mediaVersions, eq(mediaVersions.id, mediaAttachmentSelections.versionId))
      .leftJoin(sources, eq(sources.id, mediaVersions.sourceVersionId))
      .leftJoin(mediaBlobs, eq(mediaBlobs.digest, sources.blobDigest))
      .where(eq(mediaAttachmentSelections.batchId, batchId))
      .orderBy(asc(mediaAttachmentSelections.subjectId), desc(mediaAttachmentSelections.revision)),
  )
}
