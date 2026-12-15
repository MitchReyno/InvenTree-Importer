import { and, desc, eq } from 'drizzle-orm'
import type { PoolClient } from 'pg'

import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

import type { SubjectDependency } from './model.ts'
import { manualReviews } from './schema.ts'

export function selectSubjectReviews(
  client: PoolClient,
  batchId: string,
  subject: Pick<SubjectDependency, 'subjectId'>,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        id: manualReviews.id,
        dependency_bytes: manualReviews.dependencyBytes,
        dependency_digest: manualReviews.dependencyDigest,
      })
      .from(manualReviews)
      .where(
        and(eq(manualReviews.batchId, batchId), eq(manualReviews.subjectId, subject.subjectId)),
      )
      .orderBy(desc(manualReviews.createdAt), desc(manualReviews.id)),
  )
}

export function selectBatchReviews(client: PoolClient, batchId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        subjectId: manualReviews.subjectId,
        dependencyBytes: manualReviews.dependencyBytes,
        dependencyDigest: manualReviews.dependencyDigest,
      })
      .from(manualReviews)
      .where(eq(manualReviews.batchId, batchId)),
  )
}

export function insertReview(
  client: PoolClient,
  id: string,
  batchId: string,
  subject: Pick<SubjectDependency, 'subjectId' | 'bytes' | 'digest'>,
  config: { actorId: string },
) {
  return executeDatabaseQuery(
    queryDatabase(client).insert(manualReviews).values({
      id,
      batchId,
      subjectId: subject.subjectId,
      actorId: config.actorId,
      dependencyBytes: subject.bytes,
      dependencyDigest: subject.digest,
    }),
  )
}
