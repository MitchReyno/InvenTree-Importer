import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { unseededCatalogue } from './mock-inventree/unseeded-catalogue.ts'

/** What the connection probe and the detail reads already name it (`inventory-fake.ts`). */
const PART = { pk: 29, name: 'Existing Part 29' }

const CATEGORIES = ['81', '82']
const TEMPLATES = ['201', '202']
/** The category parameters of `mock-inventree/unseeded-catalogue.ts`, and the one its default is. */
const LINKS = ['301', '311', '312', '313']
/** A manufacturer, a supplier and a company that is both. */
const COMPANIES = ['601', '602', '603']

/**
 * The records `pnpm dev`'s mock starts with: the Part it advertises, so Match can check a lot that
 * uses it and a run can set its image, and what the pickers offer. Creates refuse to name a
 * record nobody seeded, so each is stored as its detail read already describes it
 * (`unseededCatalogue`). A record an earlier start seeded keeps what runs changed.
 */
export async function seedMockCatalogue(pool: Pool) {
  await transaction(pool, async (client) => {
    const seed = (table: string, columns: string[], values: unknown[]) =>
      client.query(
        `INSERT INTO ${table} (${columns.join(', ')})
         VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')}) ON CONFLICT DO NOTHING`,
        values,
      )
    for (const pk of CATEGORIES) {
      const { name } = unseededCatalogue('part/category', pk)
      await seed('fake_category', ['pk', 'name'], [pk, name])
    }
    for (const pk of TEMPLATES) {
      const { name } = unseededCatalogue('parameter/template', pk)
      await seed('fake_template', ['pk', 'name'], [pk, name])
    }
    for (const pk of LINKS) {
      const { category, template } = unseededCatalogue('part/category/parameters', pk)
      const columns = ['pk', 'category', 'template', 'default_value']
      await seed('fake_category_parameter', columns, [pk, category, template, ''])
    }
    for (const pk of COMPANIES) {
      const { name, is_manufacturer, is_supplier } = unseededCatalogue('company', pk)
      const columns = ['pk', 'name', 'is_manufacturer', 'is_supplier']
      await seed('fake_company', columns, [pk, name, is_manufacturer, is_supplier])
    }
    await seed('fake_part', ['pk', 'name', 'category'], [PART.pk, PART.name, '81'])
    // As seeding the local InvenTree leaves it, so an order stays open between rounds.
    await seed('fake_order_setting', ['key', 'value'], ['PURCHASEORDER_AUTO_COMPLETE', 'false'])
  })
}
