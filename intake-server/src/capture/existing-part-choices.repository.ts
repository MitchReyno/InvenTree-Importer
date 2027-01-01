import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'

/** The existing Part each lot uses now, or null for a new one. A lot with no Part is left out. */
export function selectLotTargets(client: PoolClient, batchId: string, lotIds: readonly string[]) {
  return client.query<{ lot_id: string; part_pk: string | null }>(
    `SELECT l.id AS lot_id, choice.value->'value'->>'pk' AS part_pk
     FROM public.capture_lot l
     JOIN LATERAL (
       SELECT s.value FROM public.capture_selection s
       WHERE s.batch_id = l.batch_id AND s.subject_id = l.part_subject_id AND s.field = 'choice'
       ORDER BY s.version DESC LIMIT 1
     ) choice ON choice.value->>'mode' IN ('set', 'create')
     WHERE l.batch_id = $1 AND l.id = ANY($2::uuid[])
     ORDER BY l.id`,
    [batchId, lotIds],
  )
}

export function insertCompanyPartConfirmation(
  client: PoolClient,
  choice: {
    batchId: string
    lotId: string
    partPk: string
    role: 'manufacturer' | 'supplier'
    observationId: string | null
    draftId: string | null
    /** The reference draft of a new supplier; a manufacturer's is a catalogue draft. */
    supplierDraftId: string | null
    number: string | null
    revision: string
    actorId: string
  },
) {
  return client.query(
    `INSERT INTO public.capture_company_part_confirmation
       (id,batch_id,lot_id,part_pk,role,observation_id,draft_id,supplier_draft_id,number,revision,actor_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      randomUUID(),
      choice.batchId,
      choice.lotId,
      choice.partPk,
      choice.role,
      choice.observationId,
      choice.draftId,
      choice.supplierDraftId,
      choice.number,
      choice.revision,
      choice.actorId,
    ],
  )
}

/** The latest company part choice per lot, Part and role, a cleared one included. */
export function selectLatestCompanyPartConfirmations(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
) {
  return client.query<{
    lot_id: string
    part_pk: string
    role: 'manufacturer' | 'supplier'
    observation_id: string | null
    target_context_id: string | null
    company_pk: string | null
    draft_id: string | null
    supplier_draft_id: string | null
    number: string | null
  }>(
    `SELECT DISTINCT ON (c.lot_id, c.part_pk, c.role)
       c.lot_id, c.part_pk::text, c.role, c.observation_id, o.target_context_id,
       o.pk AS company_pk, c.draft_id, c.supplier_draft_id, c.number
     FROM public.capture_company_part_confirmation c
     LEFT JOIN public.capture_observation o ON o.batch_id = c.batch_id AND o.id = c.observation_id
     WHERE c.batch_id = $1 AND c.lot_id = ANY($2::uuid[])
     ORDER BY c.lot_id, c.part_pk, c.role, c.revision DESC`,
    [batchId, lotIds],
  )
}
