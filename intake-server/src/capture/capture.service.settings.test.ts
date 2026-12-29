import { captureIntentFromLegacy } from '@invimport/contracts'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { STOCK_PLAN } from '#test/support/fake-executor.ts'
import { orderSetting } from '#test/support/order-settings.ts'
import { FIRST, SHELF, set, type Change, capture } from '#test/support/fake-capture.ts'

useSystemClock()

describe('capture.service', () => {
  describe('batch settings', () => {
    test('of the older form set the defaults, the title and a note', async () => {
      const { edit } = capture()

      const after = await edit({
        kind: 'settings',
        title: 'Drawer 4',
        quantity: set('5'),
        location: SHELF,
        note: 'From the shed.',
        note_subject_id: FIRST,
        context: {
          supplier: { mode: 'unset' },
          purchase_date: set('2026-01-02'),
          tags: { mode: 'unset' },
        },
      })

      assert.strictEqual(after.title, 'Drawer 4')
      assert.deepEqual(after.defaults, { quantity: set('5'), location: SHELF })
      assert.deepInclude(after.notes.at(-1), { subject_id: FIRST, text: 'From the shed.' })
      assert.deepEqual(after.context![0]!.value.purchase_date, set('2026-01-02'))
    })

    test('need text for a note, and cannot inherit a default', async () => {
      const { refusal } = capture()

      assert.strictEqual(
        await refusal({ kind: 'settings', note_subject_id: FIRST }),
        'note_text_required',
      )
      for (const kind of ['settings', 'defaults'] as const) {
        assert.strictEqual(
          await refusal({ kind, quantity: { mode: 'inherit' } }),
          'default_cannot_inherit',
        )
      }
    })
  })

  describe('batch settings with intent', () => {
    const settings = (change: object = {}): Change => ({
      kind: 'batch_settings',
      title: 'Drawer 4',
      default_location: SHELF,
      intent: captureIntentFromLegacy(undefined),
      notes: { batch: null, order: null },
      drafts: [],
      ...change,
    })

    test('replace the older form, which can no longer write what they hold', async () => {
      const { edit, refusal, tables } = capture()

      const after = await edit(settings())
      assert.deepEqual(after.defaults.location, SHELF)
      const kept = () => tables.capture_selection!.filter((row) => row.subject_id === null).length
      const before = kept()
      await edit(settings({ title: 'Drawer 5' }))
      assert.strictEqual(kept(), before, 'the same place is not kept again')

      const context = {
        supplier: { mode: 'unset' },
        purchase_date: { mode: 'unset' },
        tags: { mode: 'unset' },
      } as const
      for (const change of [
        { kind: 'settings', location: SHELF },
        { kind: 'defaults', location: SHELF },
        { kind: 'settings', context },
      ] as Change[]) {
        assert.strictEqual(await refusal(change), 'settings_intent_superseded')
      }
      assert.strictEqual(await refusal({ kind: 'settings', title: 'Drawer 6' }), 'accepted')
    })

    test('ask for no purchase order while nothing can make one', async () => {
      const { refusal } = capture()
      const intent = { ...captureIntentFromLegacy(undefined), purchase_order: orderSetting() }
      assert.strictEqual(await refusal(settings({ intent })), 'purchase_order_unavailable')
    })

    test('hold every stock default', async () => {
      const { edit } = capture()

      const after = await edit(
        settings({
          stock_defaults: {
            batch: set('B-1'),
            base: {
              batch: { mode: 'unset' },
              tags: { mode: 'unset' },
              packaging: { mode: 'unset' },
              currency: { mode: 'unset' },
            },
          },
        }),
      )

      assert.deepInclude(after.stock!.defaults, { batch: set('B-1') })
    })
  })

  describe('stock details', () => {
    const price = { mode: 'set', value: { amount: '1.5' } } as never

    test('of a lot and its context are kept with it', async () => {
      const { edit } = capture()
      const context = {
        supplier: { mode: 'inherit' },
        purchase_date: set('2026-01-02'),
        tags: { mode: 'inherit' },
      } as const

      const after = await edit({
        kind: 'lot',
        id: FIRST,
        context,
        stock: { batch: set('B-2'), base: { batch: { mode: 'inherit' } } },
      })

      assert.deepEqual(
        after.context!.map((found) => found.value),
        [context],
      )
      assert.deepInclude(after.stock!.lots[0], { lot_id: FIRST, batch: set('B-2') })
    })

    test('with a price need a currency, from the lot or the defaults', async () => {
      const { edit } = capture()
      const priced: Extract<Change, { kind: 'lot' }> = {
        kind: 'lot',
        id: FIRST,
        stock: { price, base: { price: { mode: 'inherit' } } },
      }
      assert.strictEqual(await capture().refusal(priced), 'price_currency_required')

      const own = { mode: 'set' as const, value: { amount: '1.5', currency: 'USD' } }
      const paid = await capture().edit({ ...priced, stock: { ...priced.stock!, price: own } })
      assert.deepEqual(paid.stock!.lots.at(-1)!.price, own)

      await edit({
        kind: 'defaults',
        stock: { currency: set('AUD'), base: { currency: { mode: 'unset' } } },
      })

      const after = await edit(priced)
      assert.deepEqual(after.stock!.lots.at(-1)!.price, price)
    })
  })

  describe('a new batch', () => {
    const input = { title: 'Shed', note: 'Boxes from the shed.' }

    test('has a source and stream of its own, and is made once per key', async () => {
      const { service, tables } = capture()
      assert.isUndefined(await service.retainedCreate('key', input))

      const made = (await service.create('key', input)) as CaptureSnapshotDto

      assert.deepInclude(made, { title: 'Shed', revision: '1', lots: [], archived: false })
      assert.strictEqual(made.notes[0]!.text, input.note)
      const row = tables.capture_batch!.at(-1)!
      assert.notStrictEqual(row.source_id, STOCK_PLAN.sourceId)
      assert.deepInclude(tables.capture_source!.at(-1), {
        id: row.source_id,
        namespace_key: `native_batch:${String(row.source_id)}`,
      })
      assert.deepEqual(await service.create('key', input), made)
      assert.deepEqual(await service.retainedCreate('key', input), made)
      assert.lengthOf(tables.capture_batch!, 2)
    })

    test('starts from the defaults, as records read for it', async () => {
      const { service, tables } = capture()

      const made = (await service.create('key', input, {
        location: { kind: 'location', pk: '43', name: 'Shelf' },
        supplier: {
          kind: 'company',
          pk: '6',
          name: 'Shop',
          supplier: true,
          manufacturer: false,
        },
        autoTags: true,
        instructions: 'Count the reels.',
        notices: [],
      } as never)) as CaptureSnapshotDto

      const { location } = made.defaults
      assert(location.mode === 'set')
      const read = made.observations.find((found) => found.id === location.value.observation_id)
      assert.deepInclude(read, { model: 'location', pk: '43', label: 'Shelf' })
      const { supplier, shared_tags } = made.settings_intent!.value
      assert(supplier.selection.mode === 'existing')
      assert.strictEqual(supplier.selection.reference.pk, '6')
      assert.isTrue(shared_tags.auto)
      assert.deepInclude(tables.capture_instruction![0], {
        batch_id: made.id,
        text: 'Count the reels.',
      })
    })

    test('is refused once its defaults’ target context has gone', async () => {
      const { service, tables } = capture()
      tables.target![0]!.current_context_id = testId('b', 9)

      await expect(
        service.create('key', input, { autoTags: false, notices: [] } as never),
      ).rejects.toMatchObject({ code: 'target_context_changed' })
      assert.lengthOf(tables.capture_batch!, 1)
    })
  })
})
