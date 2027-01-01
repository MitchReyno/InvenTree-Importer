import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import type { CatalogueModel } from './inventree-1.5.0-catalogue-fake.ts'
import type { Client } from './inventree-1.5.0-shared.ts'

// Someone deletes a catalogue record in InvenTree. Not recorded: each effect on other records is
// read from 1.5.0's source.

/**
 * The category's Parts and its direct children move to its parent (`PartCategory.delete`,
 * part/models.py; `handle_tree_delete`, InvenTree/models.py), and its links go with it
 * (`PartCategoryParameterTemplate.category`, `on_delete=CASCADE`, part/models.py).
 */
async function deleteCategory(client: Client, pk: string) {
  const deleted = await client.query(
    'DELETE FROM fake_match_category WHERE pk = $1 RETURNING parent',
    [pk],
  )
  const parent = (deleted.rows[0] as { parent: string | null } | undefined)?.parent ?? null
  await client.query('UPDATE fake_match_category SET parent = $2 WHERE parent = $1', [pk, parent])
  await client.query('UPDATE fake_match_part SET category = $2 WHERE category = $1', [pk, parent])
  await client.query(
    `UPDATE fake_part SET body = jsonb_set(body, '{category}', COALESCE(to_jsonb($2::bigint), 'null'))
     WHERE body->>'category' = $1`,
    [pk, parent],
  )
  await client.query('DELETE FROM fake_match_category_parameter WHERE category = $1', [pk])
}

/**
 * Its links and every value of it go too (`PartCategoryParameterTemplate.template`, part/models.py,
 * and `Parameter.template`, common/models.py, both `on_delete=CASCADE`).
 */
async function deleteTemplate(client: Client, pk: string) {
  await client.query('DELETE FROM fake_template WHERE pk = $1', [pk])
  await client.query('DELETE FROM fake_match_category_parameter WHERE template = $1', [pk])
  await client.query('DELETE FROM fake_match_parameter WHERE template = $1', [pk])
  await client.query(
    "DELETE FROM fake_supported WHERE family = 'parameter' AND body->>'template' = $1",
    [pk],
  )
}

/**
 * The company parts naming it go too, and with a manufacturer part its supplier parts
 * (`ManufacturerPart.manufacturer`, `SupplierPart.supplier` and `SupplierPart.manufacturer_part`,
 * all `on_delete=CASCADE`, company/models.py).
 */
async function deleteCompany(client: Client, pk: string) {
  await client.query('DELETE FROM fake_company WHERE pk = $1', [pk])
  await client.query("DELETE FROM fake_record WHERE family = 'company' AND pk = $1", [pk])
  await client.query('DELETE FROM fake_match_manufacturer_part WHERE manufacturer = $1', [pk])
  await client.query('DELETE FROM fake_match_supplier_part WHERE supplier = $1', [pk])
  await client.query(
    `WITH gone AS (
       DELETE FROM fake_supported
       WHERE family = 'manufacturer' AND body->>'manufacturer' = $1 RETURNING pk
     )
     DELETE FROM fake_supported
     WHERE family = 'supplier'
       AND (body->>'supplier' = $1 OR body->>'manufacturer_part' IN (SELECT pk::text FROM gone))`,
    [pk],
  )
}

const DELETES: Record<CatalogueModel, (client: Client, pk: string) => Promise<unknown>> = {
  category: deleteCategory,
  template: deleteTemplate,
  link: (client, pk) =>
    client.query('DELETE FROM fake_match_category_parameter WHERE pk = $1', [pk]),
  company: deleteCompany,
}

export async function deleteCatalogueRecord(pool: Pool, model: CatalogueModel, pk: string) {
  await transaction(pool, async (client) => {
    await DELETES[model](client, pk)
    await client.query(
      'INSERT INTO fake_deleted_catalogue (model, pk) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [model, pk],
    )
  })
}
