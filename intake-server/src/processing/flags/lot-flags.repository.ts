import type { PoolClient } from 'pg'
import type { LotFlagDto, ProcessingFieldDto, SessionFlagDto } from '@invimport/contracts'

/** What a flag says; `job_id` is the lineage that raised it. */
export interface FlagContent {
  batchId: string
  lotId: string
  jobId: string
  kind: SessionFlagDto['kind']
  fields: readonly ProcessingFieldDto[]
  text: string
}

export interface StoredFlag {
  id: string
  lot_id: string
  job_id: string
  kind: SessionFlagDto['kind']
  fields: ProcessingFieldDto[]
  text: string
  state: SessionFlagDto['state']
}

export function insertLotFlag(
  client: PoolClient,
  flag: FlagContent & { id: string; attemptId: string; state: 'open' },
) {
  return client.query(
    `INSERT INTO public.processing_lot_flag(id,batch_id,lot_id,job_id,attempt_id,kind,fields,text,state)
     VALUES($1,$2,$3,$4,$5,$6,$7::text[],$8,$9)`,
    [
      flag.id,
      flag.batchId,
      flag.lotId,
      flag.jobId,
      flag.attemptId,
      flag.kind,
      [...flag.fields],
      flag.text,
      flag.state,
    ],
  )
}

export function selectLotFlag(client: PoolClient, batchId: string, id: string) {
  return client.query<StoredFlag>(
    `SELECT id, lot_id, job_id, kind, fields, text, state
     FROM public.processing_lot_flag WHERE batch_id=$1 AND id=$2`,
    [batchId, id],
  )
}

/** The lineage's flag saying exactly this, unless it was withdrawn. */
export function selectSameFlag(client: PoolClient, flag: FlagContent) {
  return client.query<StoredFlag>(
    `SELECT id, lot_id, job_id, kind, fields, text, state
     FROM public.processing_lot_flag
     WHERE job_id=$1 AND lot_id=$2 AND kind=$3 AND fields=$4::text[] AND text=$5
       AND state<>'withdrawn'`,
    [flag.jobId, flag.lotId, flag.kind, [...flag.fields], flag.text],
  )
}

export function countOpenLotFlags(
  client: PoolClient,
  batchId: string,
  lotId: string,
  kind: SessionFlagDto['kind'],
) {
  return client.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM public.processing_lot_flag
     WHERE batch_id=$1 AND lot_id=$2 AND kind=$3 AND state='open'`,
    [batchId, lotId, kind],
  )
}

/** How many flags a lineage has raised, whatever became of them. */
export function countJobFlags(client: PoolClient, jobId: string) {
  return client.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM public.processing_lot_flag WHERE job_id=$1`,
    [jobId],
  )
}

export function updateFlagWithdrawn(client: PoolClient, id: string, state: 'withdrawn') {
  return client.query(
    `UPDATE public.processing_lot_flag SET state=$2, closed_at=now() WHERE id=$1 AND state='open'`,
    [id, state],
  )
}

export function updateFlagResolved(
  client: PoolClient,
  id: string,
  state: 'resolved',
  resolvedBy: string,
  reason: string | null,
) {
  return client.query(
    `UPDATE public.processing_lot_flag
     SET state=$2, closed_at=now(), resolved_by=$3, reason=$4 WHERE id=$1 AND state='open'`,
    [id, state, resolvedBy, reason],
  )
}

/** The batch's open flags, oldest first, each with the stage whose session raised it. */
export function selectOpenFlags(client: PoolClient, batchId: string) {
  return client.query<Omit<StoredFlag, 'state'> & { stage: LotFlagDto['stage']; raised_at: Date }>(
    `SELECT f.id, f.lot_id, f.job_id, f.kind, f.fields, f.text, f.raised_at, j.stage
     FROM public.processing_lot_flag f
     JOIN public.processing_job j ON j.id=f.job_id
     WHERE f.batch_id=$1 AND f.state='open'
     ORDER BY f.raised_at, f.id`,
    [batchId],
  )
}

/** The flags a lineage still has open, oldest first. */
export function selectLineageFlags(client: PoolClient, jobId: string) {
  return client.query<Omit<StoredFlag, 'job_id' | 'state'>>(
    `SELECT id, kind, lot_id, fields, text FROM public.processing_lot_flag
     WHERE job_id=$1 AND state='open' ORDER BY raised_at, id`,
    [jobId],
  )
}

export function selectProblemLots(client: PoolClient, batchId: string) {
  return client.query<{ lot_id: string }>(
    `SELECT DISTINCT lot_id FROM public.processing_lot_flag
     WHERE batch_id=$1 AND kind='problem' AND state='open'`,
    [batchId],
  )
}
