import type { Pool } from 'pg'

/** The create intents these witnesses name, from the steps' journal and the record files'. */
export function selectWitnessedCreates(pool: Pick<Pool, 'query'>, intentIds: readonly string[]) {
  return pool.query<{
    id: string
    request_digest: Buffer
    deployment_id: string
    plan_digest: Buffer
  }>(
    `SELECT i.id,i.request_digest,a.deployment_id,a.plan_digest
     FROM executor_supported_intent i JOIN executor_run r ON r.id=i.run_id
     JOIN executor_approval a ON a.id=r.approval_id
     WHERE i.id=ANY($1::uuid[]) AND i.kind='create'
     UNION ALL
     SELECT i.id,i.request_digest,a.deployment_id,a.plan_digest
     FROM executor_record_file_intent i JOIN executor_run r ON r.id=i.run_id
     JOIN executor_approval a ON a.id=r.approval_id
     WHERE i.id=ANY($1::uuid[]) AND i.kind='upload'`,
    [intentIds],
  )
}
