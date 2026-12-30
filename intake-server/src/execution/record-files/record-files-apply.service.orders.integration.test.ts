import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { orderEffectsFixture, PRICED, SUPPLIER_PART } from '#test/support/order-effects.ts'
import { reserveWithFiles } from '#test/support/record-files-sent.ts'
import { selectFileBytes } from './record-files.repository.ts'

useSystemClock()

interface Document {
  record: { model: string; pk: string }
  changes: { kind: string; outcome: string; values: Record<string, unknown> }[]
  follows_sha256?: string
}

describe('what an order’s file says', () => {
  test('each round that wrote to an order gives it one file, which tells of its lines', async (t) => {
    const f = await orderEffectsFixture(t)
    const { pool } = f.fixture.db
    const round = async (fields: Parameters<typeof f.order>[0], lot: 'a' | 'b') => {
      const operations = [f.stock(lot, PRICED)]
      const purchaseOrder = f.order({ ...fields, lots: { [lot]: { stock: PRICED } } })
      const run = await reserveWithFiles(f.base, { operations, purchaseOrder })
      assert.strictEqual((await f.apply(run.runId)).state, 'settled_complete')
      assert.deepEqual(await run.send(), { ended: 'sent' })
      const files = (await run.files()).filter(({ recordModel }) => recordModel === 'purchaseorder')
      assert.lengthOf(files, 1)
      const [{ fileBytes }] = await selectFileBytes(pool, files[0]!.id)
      const document = JSON.parse(fileBytes!.toString('utf8')) as Document
      const told = document.changes.map(({ kind, outcome }) => [kind, outcome])
      return { runId: run.runId, digest: files[0]!.fileDigest.toString('hex'), document, told }
    }

    const first = await round({ note: 'Two bags' }, 'a')
    const { pk } = await f.onlyOrder()
    assert.deepEqual(first.document.record, { model: 'purchaseorder', pk: String(pk) })
    assert.deepEqual(first.told, [
      ['create_order', 'written'],
      ['order_note', 'written'],
      ['create_order_line', 'written'],
      ['issue_order', 'written'],
    ])
    const [created, , line] = first.document.changes
    assert.include(created!.values, { supplier_reference: 'SO-1', creation_date: '2026-12-01' })
    assert.deepInclude(line!.values, {
      supplier_part: { pk: SUPPLIER_PART },
      purchase_price: '0.35',
    })

    const prior = await f.run(first.runId).prior()
    const second = await round({ prior, status: 'placed', finishes: true }, 'b')
    assert.deepEqual(second.document.record, first.document.record)
    assert.deepEqual(second.told, [
      ['create_order_line', 'written'],
      ['complete_order', 'written'],
    ])
    assert.lengthOf(
      (await f.requests('POST', '/api/attachment/')).filter(({ body }) =>
        body.includes('name="model_type"\r\n\r\npurchaseorder\r\n'),
      ),
      2,
    )
  })

  test('an order InvenTree already had is told as that, with no time it was sent', async (t) => {
    const f = await orderEffectsFixture(t)
    await f.addTagged()
    const run = await reserveWithFiles(f.base, {
      operations: [f.stock('a')],
      purchaseOrder: f.order(),
    })
    await f.apply(run.runId)
    await run.send()
    const file = (await run.files()).find(({ recordModel }) => recordModel === 'purchaseorder')!
    const [{ fileBytes }] = await selectFileBytes(f.fixture.db.pool, file.id)
    const { changes } = JSON.parse(fileBytes!.toString('utf8')) as Document
    const told = changes.map((change) => [change.kind, change.outcome, 'sent_at' in change])
    assert.deepEqual(told, [
      ['create_order', 'already_done', false],
      ['create_order_line', 'written', true],
      ['issue_order', 'written', true],
    ])
  })
})
