import type { PoolClient } from 'pg'

export function selectInputPage(client: PoolClient, inputId: string, index: number) {
  return client.query<{ page_bytes: Buffer; page_digest: Buffer }>(
    'SELECT page_bytes,page_digest FROM public.processing_input_page WHERE input_id=$1 AND page_index=$2',
    [inputId, index],
  )
}

export function insertInputPage(
  client: PoolClient,
  inputId: string,
  pagePageIndex: number,
  pageBytes: Buffer<ArrayBufferLike>,
  pageDigest: Buffer<ArrayBufferLike>,
) {
  return client.query(
    `INSERT INTO public.processing_input_page(input_id,page_index,page_bytes,page_digest)
       VALUES ($1,$2,$3,$4)`,
    [inputId, pagePageIndex, pageBytes, pageDigest],
  )
}

export function insertBriefView(
  client: PoolClient,
  attemptId: string,
  digest: NonSharedBuffer,
  bytes: Buffer<ArrayBuffer>,
) {
  return client.query(
    `INSERT INTO public.processing_brief_view(attempt_id,brief_digest,brief_bytes)
     VALUES ($1,$2,$3)
     ON CONFLICT (attempt_id,brief_digest) DO UPDATE SET read_at=clock_timestamp()`,
    [attemptId, digest, bytes],
  )
}

export function deleteOlderBriefViews(
  client: PoolClient,
  attemptId: string,
  briefViewsPerAttempt: 4,
) {
  return client.query(
    `DELETE FROM public.processing_brief_view WHERE attempt_id=$1 AND brief_digest NOT IN (
       SELECT brief_digest FROM public.processing_brief_view WHERE attempt_id=$1
       ORDER BY read_at DESC, brief_digest LIMIT $2)`,
    [attemptId, briefViewsPerAttempt],
  )
}

/** The view the attempt read most recently, in the order `deleteOlderBriefViews` keeps them. */
export function selectLatestBriefView(client: PoolClient, attemptId: string) {
  return client.query<{ brief_bytes: Buffer; brief_digest: Buffer }>(
    `SELECT brief_bytes,brief_digest FROM public.processing_brief_view
     WHERE attempt_id=$1 ORDER BY read_at DESC, brief_digest LIMIT 1`,
    [attemptId],
  )
}

export function selectBriefView(client: PoolClient, attemptId: string, from: Buffer<ArrayBuffer>) {
  return client.query<{ brief_bytes: Buffer; brief_digest: Buffer }>(
    `SELECT brief_bytes,brief_digest FROM public.processing_brief_view
     WHERE attempt_id=$1 AND brief_digest=$2`,
    [attemptId, from],
  )
}
