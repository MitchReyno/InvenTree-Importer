import { assert, type TestContext } from 'vitest'
import { catalogueBatch } from './catalogue-batch.ts'
import { importRounds, type REFUSED_PRICE, type TAKEN_PRICE } from './rounds.ts'

/** Two lots for new Parts in a new category, whose price decides whether InvenTree takes their stock. */
export async function releasedCatalogue(t: TestContext) {
  const batch = await catalogueBatch(t)
  const { capture, edit, ids, issues } = batch
  const price = (value: typeof REFUSED_PRICE | typeof TAKEN_PRICE, lot = capture.a.id) => {
    const held = capture.batch.stock?.lots.find((item) => item.lot_id === lot)?.price
    return edit({
      kind: 'lot',
      id: lot,
      stock: { price: value, base: { price: held ?? { mode: 'inherit' } } },
    })
  }
  const renameDraft = (from: string, to: string) =>
    edit({
      kind: 'catalogue_draft',
      op: 'update',
      draft_id: ids.memory,
      update: { kind: 'category', set: { name: to }, base: { name: from } },
    })
  const renamePart = (name: string) => {
    const part = capture.batch.parts.find((item) => item.id === capture.partId)!
    assert(part.choice.mode === 'create')
    const spec = { ...part.choice.spec, name }
    return edit({ kind: 'part', id: part.id, choice: { mode: 'create', spec } })
  }
  const codes = async () => (await issues()).map(({ code }) => code)
  /** The PKs InvenTree has of the batch's new category or Part. */
  const made = async (record: 'category' | 'part') => {
    const [table, name] =
      record === 'part' ? ['fake_listed_part', 'NMC27C256'] : ['fake_match_category', 'Memory']
    const { rows } = await batch.fixture.db.pool.query<{ pk: string }>(
      `SELECT pk::text FROM ${table} WHERE name = $1`,
      [name],
    )
    return rows.map(({ pk }) => pk)
  }
  const rounds = importRounds(batch.fixture, batch)
  return { ...batch, ...rounds, price, renameDraft, renamePart, codes, made }
}
