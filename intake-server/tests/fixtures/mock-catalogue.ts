import type { Pool } from 'pg'

/** What the connection probe and the detail reads already name it (`inventory-fake.ts`). */
const PART = { pk: 29, name: 'Existing Part 29' }
/** What a detail read answers for the unseeded one (`unseededCatalogue`, `effects-fake.ts`). */
const CATEGORY = { pk: 81, name: 'Resistors' }

/**
 * The Match records behind the Part `pnpm dev`'s mock advertises, so Match can check a lot that
 * uses it and a run can set its image. A Part an earlier start seeded keeps what runs changed.
 */
export async function seedMockCatalogue(pool: Pool) {
  await pool.query(
    'INSERT INTO fake_match_category (pk, name) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [CATEGORY.pk, CATEGORY.name],
  )
  await pool.query(
    'INSERT INTO fake_match_part (pk, name, category) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
    [PART.pk, PART.name, CATEGORY.pk],
  )
}
