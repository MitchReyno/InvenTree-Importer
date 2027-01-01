import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { assert, describe, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import {
  lotStockSelections,
  type CaptureStockDetailsDto,
  type ManualPreparationResultDto,
  type ManualWorkspaceDto,
  type PreparationTreeDto,
} from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { applyInProcess } from '#test/support/in-process-apply.ts'
import { manualFixture } from '#test/support/manual.ts'
import { MAX_PREVIEW_BYTES } from './prepare-selection.service.ts'

useSystemClock()

describe('stock details through review, preparation and apply', () => {
  type StockEdit = Partial<Omit<CaptureStockDetailsDto['lots'][number], 'lot_id'>>

  async function seeded(t: TestContext, version: 'fourth' | 'fifth') {
    const fixture = await manualFixture({ media: true, [version]: true })
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    /** Saves lot A's details as its stock record does, each with the value it showed. */
    const save = async (stock: StockEdit) => {
      const held = lotStockSelections(capture.batch.stock, capture.a.id)
      const base = Object.fromEntries(
        Object.keys(stock).map((field) => [field, held[field as keyof typeof held]]),
      )
      await capture.edit({ kind: 'lot', id: capture.a.id, stock: { ...stock, base } as never })
    }
    const scope = () => ({
      expected_batch_revision: capture.batch.revision,
      selected_lot_ids: [capture.a.id],
    })
    const review = async () => {
      const reviewed = await fixture.http(`/batches/${capture.batch.id}/reviews`, scope())
      return reviewed.status === 200
    }
    const prepare = async () => {
      const result = await fixture.http(`/batches/${capture.batch.id}/preparations`, scope())
      assert.strictEqual(result.status, 200, JSON.stringify(result.value))
      return result.value as ManualPreparationResultDto
    }
    return { fixture, capture, save, review, prepare }
  }

  const set = <T>(value: T) => ({ mode: 'set' as const, value })
  const codes = (result: ManualPreparationResultDto) =>
    result.status === 'blocked' ? result.issues.map((issue) => issue.code) : [result.status]

  test('a /5 deployment prepares, shows and applies the details and tags the operator set', async (t) => {
    const { fixture, capture, save, review, prepare } = await seeded(t, 'fifth')
    await save({
      batch: set('9402'),
      packaging: set({ kind: 'Tube', seal: 'sealed' as const }),
      // The longest notes, four bytes each: every retained copy of them must fit.
      notes: set('😀'.repeat(8192)),
      condition: { mode: 'unknown' },
      tags: set(['NOS']),
      price: set({ amount: '0.35', currency: 'AUD' }),
    })
    assert.isTrue(await review())
    const result = await prepare()
    assert(result.status === 'prepared', JSON.stringify(codes(result)))
    const { preparation } = result
    const details = {
      batch: '9402',
      packaging: 'Tube, sealed',
      notes: '😀'.repeat(8192),
      price: { amount: '0.35', currency: 'AUD' },
      tags: ['NOS'],
      not_set: ['condition'],
    }
    assert.deepEqual(preparation.effects[0]!.stock_details, details as never)

    const tree = (await fixture.http(`/preparations/${preparation.id}/tree`))
      .value as PreparationTreeDto
    assert.isTrue(tree.complete)
    const item = tree.nodes!.find((node) => node.lot_id === capture.a.id)!
    assert.deepEqual(item.stock_details, details as never)

    const approved = await fixture.http(
      `/preparations/${preparation.id}/approvals`,
      {
        preparation_id: preparation.id,
        expected_plan_sha256: preparation.plan_sha256,
        expected_review_fingerprint: preparation.review_fingerprint,
        selected_lot_ids: preparation.selected_lot_ids,
        expected_target_revision: preparation.target_revision,
      },
      randomUUID(),
    )
    assert.strictEqual(approved.status, 200, JSON.stringify(approved.value))
    const { run_id: runId } = approved.value as { run_id: string }
    const applied = await applyInProcess(fixture, runId)
    assert.strictEqual(applied.state, 'settled_complete', JSON.stringify(applied))
    const [stock] = await fixture.fake.items()
    assert.deepEqual(await fixture.fake.itemTags(stock!.pk), ['NOS'])
    const [note] = await fixture.fake.notes()
    assert.deepInclude(note, {
      model_id: Number(stock!.pk),
      content: `<p>${'😀'.repeat(8192)}</p>`,
    })
    const [create] = (await fixture.fake.records()).filter(
      (sent) => sent.method === 'POST' && sent.path === '/api/stock/',
    )
    assert.deepInclude(JSON.parse(create!.body.toString('utf8')), {
      batch: '9402',
      packaging: 'Tube, sealed',
      purchase_price: '0.35',
      purchase_price_currency: 'AUD',
    })
  })

  test('a detail changed after the review needs another review', async (t) => {
    const { save, review, prepare } = await seeded(t, 'fifth')
    await save({ batch: set('9402') })
    assert.isTrue(await review())
    await save({ batch: set('9403') })

    assert.deepEqual(codes(await prepare()), ['current_review_required'])
    assert.isTrue(await review())
    assert.deepEqual(codes(await prepare()), ['prepared'])
  })

  test('new old stock without its packaging, and details on /4, are blocked by name', async (t) => {
    const fifth = await seeded(t, 'fifth')
    await fifth.save({ tags: set(['NOS']) })
    await fifth.review()
    assert.include(codes(await fifth.prepare()), 'nos_packaging_required')

    const fourth = await seeded(t, 'fourth')
    await fourth.save({ batch: { mode: 'unknown' } })
    assert.isTrue(await fourth.review())
    assert.deepEqual(codes(await fourth.prepare()), ['prepared'])
    await fourth.save({ batch: set('9402') })
    await fourth.review()
    assert.include(codes(await fourth.prepare()), 'stock_details_unavailable')
  })

  test('repeated large preparations leave the batch readable, listing the newest that fit', async (t) => {
    const { fixture, capture, save, review, prepare } = await seeded(t, 'fifth')
    const workspace = async () => {
      const read = await fixture.http(`/batches/${capture.batch.id}/manual`)
      assert.strictEqual(read.status, 200, JSON.stringify(read.value))
      return read.value as ManualWorkspaceDto
    }
    const prepared: string[] = []
    const prepareAgain = async () => {
      const result = await prepare()
      assert(result.status === 'prepared', JSON.stringify(codes(result)))
      prepared.unshift(result.preparation.id)
      return Buffer.byteLength(canonical(result.preparation))
    }
    const listed = (read: ManualWorkspaceDto) => read.preparations.map((value) => value.id)

    // Notes that make eight previews fill the limit exactly, whatever else a preview holds.
    await save({ notes: set('n') })
    assert.isTrue(await review())
    const withoutNotes = (await prepareAgain()) - 1
    const wanted = MAX_PREVIEW_BYTES / 8
    const filler = wanted - withoutNotes
    await save({ notes: set('😀'.repeat(Math.floor(filler / 4)) + 'n'.repeat(filler % 4)) })
    assert.isTrue(await review())
    prepared.length = 0
    for (let count = 0; count < 8; count += 1) {
      assert.strictEqual(await prepareAgain(), wanted)
    }
    const full = await workspace()
    assert.deepEqual(listed(full), prepared)
    assert.isFalse(full.preparations_truncated)
    assert.isAbove(Buffer.byteLength(canonical(full)), MAX_PREVIEW_BYTES, 'lots are never counted')

    await prepareAgain()
    const over = await workspace()
    assert.deepEqual(listed(over), prepared.slice(0, 8))
    assert.isTrue(over.preparations_truncated)
  })
})
