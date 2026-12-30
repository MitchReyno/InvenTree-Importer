import type { Pool, PoolClient } from 'pg'

/**
 * How InvenTree answered the reads and checks of single records by every run of a source, and by the
 * pass that attaches each run's provenance files, oldest first. Only replies with one of these
 * statuses, and only about these PKs when given. A check that didn't find an ID the operator named is
 * left out: InvenTree says the same of one it hasn't used yet. So are the reads that `/1` to `/3`
 * plans keep with their attachments, since only an owned fake runs those.
 */
export async function selectSourceLooks(
  client: Pool | PoolClient,
  source: { targetId: string; originalKey: string },
  { statuses, pks = null }: { statuses: readonly number[]; pks?: readonly string[] | null },
) {
  const { rows } = await client.query<{
    requestBytes: Buffer
    requestDigest: Buffer
    status: number
    responseBytes: Buffer | null
    responseDigest: Buffer | null
  }>(
    `SELECT looks.request_bytes AS "requestBytes", looks.request_digest AS "requestDigest",
            looks.status, looks.response_bytes AS "responseBytes",
            looks.response_digest AS "responseDigest"
       FROM (
         SELECT i.run_id, i.request_bytes, i.request_digest, i.created_at, i.sequence,
                r.status, r.response_bytes, r.response_digest
           FROM executor_supported_intent i
           JOIN executor_supported_result r ON r.intent_id=i.id
           LEFT JOIN executor_supported_recovery c ON c.id=i.recovery_id
          WHERE i.kind IN ('read','verify') AND (r.status=200 OR c.kind IS DISTINCT FROM 'name_record')
         UNION ALL
         SELECT i.run_id, i.request_bytes, i.request_digest, i.created_at, i.sequence,
                r.status, r.response_bytes, r.response_digest
           FROM executor_record_file_intent i
           JOIN executor_record_file_result r ON r.intent_id=i.id
          WHERE i.kind='read'
       ) looks
       JOIN executor_run e ON e.id=looks.run_id
      WHERE e.target_id=$1 AND e.original_key=$2 AND looks.status=ANY($3::int[])
        AND ($4::text[] IS NULL
          OR convert_from(looks.request_bytes,'UTF8')::jsonb->>'pk'=ANY($4::text[]))
      ORDER BY looks.created_at, looks.sequence`,
    [source.targetId, source.originalKey, [...statuses], pks && [...pks]],
  )
  return rows
}
