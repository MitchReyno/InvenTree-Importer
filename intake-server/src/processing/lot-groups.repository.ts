import type { Pool, PoolClient } from 'pg'
import type { LotGroupStage } from './model.ts'

export function shareLineageNoWait(client: PoolClient, currentGroupLineageId: string) {
  return client.query(`SELECT 1 FROM public.agent_session_lineage WHERE id=$1 FOR SHARE NOWAIT`, [
    currentGroupLineageId,
  ])
}

export function selectLineageBatchId(client: PoolClient, submissionLineageId: string) {
  return client.query<{ batch_id: string }>(
    'SELECT batch_id FROM public.agent_session_lineage WHERE id=$1',
    [submissionLineageId],
  )
}

export function lockGroupLineage(client: PoolClient, submissionLineageId: string) {
  return client.query(
    `SELECT 1 FROM public.agent_session_lineage l WHERE l.id=$1 AND l.kind='group' FOR UPDATE`,
    [submissionLineageId],
  )
}

export function selectLineageFacts(client: PoolClient, lineageId: string) {
  return client.query<{
    actor_id: string
    target_id: string
    target_context_id: string
    input_version: string | null
  }>(
    // A lineage is a job's own or a lot group's; an unclaimed lot job, queued only for `/7`
    // groups, has no attempt yet.
    `SELECT b.actor_id,b.target_id,b.target_context_id,
       CASE WHEN j.current_attempt_id IS NULL AND j.queue_generation>0 THEN 'bench-intake-input/7'
         ELSE convert_from(i.manifest_bytes,'UTF8')::jsonb->>'schema_version' END AS input_version
     FROM public.agent_session_lineage l
     JOIN public.capture_batch b ON b.id=l.batch_id
     LEFT JOIN public.processing_job j ON j.id=l.id
     LEFT JOIN public.processing_lot_group g ON g.lineage_id=l.id
     LEFT JOIN public.processing_attempt a ON a.id=COALESCE(g.attempt_id,j.current_attempt_id)
     LEFT JOIN public.processing_input i ON i.id=a.input_id
     WHERE l.id=$1`,
    [lineageId],
  )
}

export function selectLotGroups(client: PoolClient | Pool, attemptIds: readonly string[]) {
  return client.query<{
    attempt_id: string
    lineage_id: string
    stage: LotGroupStage
    lots_per_session: number
  }>(
    `SELECT attempt_id, lineage_id, stage, lots_per_session FROM public.processing_lot_group
     WHERE attempt_id=ANY($1::uuid[])`,
    [[...attemptIds]],
  )
}

export function selectLineageGroupAttempt(client: PoolClient, lineageId: string) {
  return client.query<{ attempt_id: string }>(
    'SELECT attempt_id FROM public.processing_lot_group WHERE lineage_id=$1',
    [lineageId],
  )
}

export function selectHoldingGroupAttempt(client: PoolClient, jobId: string) {
  return client.query<{ attempt_id: string }>(
    `SELECT w.attempt_id FROM public.processing_lot_work w
     WHERE w.job_id=$1 AND w.group_lineage_id IS NOT NULL AND w.membership_state='active'`,
    [jobId],
  )
}

export function selectLineageBatchRevision(client: PoolClient, groupLineageId: string) {
  return client.query<{ revision: string }>(
    `SELECT b.revision::text AS revision FROM public.agent_session_lineage l
     JOIN public.capture_batch b ON b.id=l.batch_id WHERE l.id=$1`,
    [groupLineageId],
  )
}

export function insertSessionLineage(
  client: PoolClient,
  lineageId: `${string}-${string}-${string}-${string}-${string}`,
  snapshotId: string,
  stage: 'research' | 'images',
  kind: 'group',
) {
  return client.query(
    `INSERT INTO public.agent_session_lineage(id,batch_id,kind,stage) VALUES($1,$2,$4,$3)`,
    [lineageId, snapshotId, stage, kind],
  )
}

export function insertLotGroup(
  client: PoolClient,
  attemptId: `${string}-${string}-${string}-${string}-${string}`,
  lineageId: `${string}-${string}-${string}-${string}-${string}`,
  stage: 'research' | 'images',
  lotsPerSession: number,
) {
  return client.query(
    `INSERT INTO public.processing_lot_group(attempt_id,lineage_id,stage,lots_per_session)
     VALUES($1,$2,$3,$4)`,
    [attemptId, lineageId, stage, lotsPerSession],
  )
}

export function insertLotRestart(client: PoolClient, jobId: string) {
  return client.query('INSERT INTO public.processing_lot_restart(job_id) VALUES($1)', [jobId])
}

export function selectActiveGroupMembership(client: PoolClient, jobId: string, attemptId: string) {
  return client.query(
    `SELECT 1 FROM public.processing_lot_work WHERE job_id=$1 AND attempt_id=$2
     AND group_lineage_id IS NOT NULL AND membership_state='active'`,
    [jobId, attemptId],
  )
}
