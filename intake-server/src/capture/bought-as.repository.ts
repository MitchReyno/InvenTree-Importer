import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'

export interface BoughtAsRow {
  lot_id: string
  part_pk: string | null
  part_subject_id: string | null
  supplier_pk: string | null
  supplier_draft_id: string | null
  numbers: string[]
  supplier_part_pk: string | null
  number: string | null
  no_number: true | null
}

export function insertBoughtAs(
  client: PoolClient,
  row: BoughtAsRow & { batchId: string; revision: string; actorId: string },
) {
  return client.query(
    `INSERT INTO public.capture_bought_as
       (id,batch_id,lot_id,part_pk,part_subject_id,supplier_pk,supplier_draft_id,numbers,
        supplier_part_pk,number,no_number,revision,actor_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      randomUUID(),
      row.batchId,
      row.lot_id,
      row.part_pk,
      row.part_subject_id,
      row.supplier_pk,
      row.supplier_draft_id,
      row.numbers,
      row.supplier_part_pk,
      row.number,
      row.no_number,
      row.revision,
      row.actorId,
    ],
  )
}

/** The latest row of each lot, one that took its choice back included. */
export function selectLatestBoughtAs(
  client: PoolClient,
  batchId: string,
  lotIds: readonly string[],
) {
  return client.query<BoughtAsRow>(
    `SELECT DISTINCT ON (lot_id)
       lot_id, part_pk::text, part_subject_id, supplier_pk::text, supplier_draft_id, numbers,
       supplier_part_pk::text, number, no_number
     FROM public.capture_bought_as
     WHERE batch_id = $1 AND lot_id = ANY($2::uuid[])
     ORDER BY lot_id, revision DESC`,
    [batchId, lotIds],
  )
}
