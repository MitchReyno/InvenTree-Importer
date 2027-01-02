import { emptySettingsIntent } from '@invimport/contracts'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { testId, settingsSave } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { STOCK_PLAN } from '#test/support/fake-executor.ts'
import { FIRST, SHELF, set, type Change, capture } from '#test/support/fake-capture.ts'
import { BATCH } from '#test/support/fake-manual-run.ts'

useSystemClock()

describe('capture.service', () => {
  describe('batch settings', () => {
    /** Saves these over what the batch holds now. */
    const save = async ({ edit, service }: ReturnType<typeof capture>, change: object = {}) =>
      edit(
        settingsSave((await service.read(BATCH)) as CaptureSnapshotDto, {
          title: 'Drawer 4',
          default_location: SHELF,
          ...change,
        }),
      )

    test('keep the title, place and dates, writing only what changed', async () => {
      const world = capture()
      const { tables } = world
      const intent = emptySettingsIntent()
      intent.order.purchase_date = { mode: 'manual', value: '2026-01-02' }

      const after = await save(world, { intent })
      assert.strictEqual(after.title, 'Drawer 4')
      assert.deepEqual(after.defaults, { location: SHELF })
      assert.deepEqual(after.context[0]!.value.purchase_date, set('2026-01-02'))

      const kept = () => [
        tables.capture_selection!.filter((row) => row.subject_id === null).length,
        tables.capture_context!.length,
      ]
      const before = kept()
      const renamed = await save(world, { intent, title: 'Drawer 5' })
      assert.strictEqual(renamed.title, 'Drawer 5')
      assert.deepEqual(kept(), before, 'the same place and context are not kept again')
    })

    test('write no context while nothing in it was given', async () => {
      const after = await save(capture())
      assert.deepEqual(after.context, [])
    })

    test('are refused over a value another client saved, and written over none of it', async () => {
      const world = capture()
      const shown = (await world.service.read(BATCH)) as CaptureSnapshotDto
      await save(world, { notes: { batch: 'Theirs', order: null } })

      await expect(
        world.edit(settingsSave(shown, { title: 'Mine', notes: { batch: 'Mine', order: null } })),
      ).rejects.toMatchObject({
        code: 'setting_changed',
        statusCode: 412,
        fields: ['title', 'batch_note'],
      })
      const kept = (await world.service.read(BATCH)) as CaptureSnapshotDto
      assert.strictEqual(kept.title, 'Drawer 4')

      const after = await world.edit(settingsSave(shown, { notes: { batch: null, order: 'Mine' } }))
      assert.deepEqual(
        after.setting_notes.map(({ text }) => text),
        ['Theirs', 'Mine'],
      )
    })

    test('hold every stock default', async () => {
      const after = await save(capture(), { stock: { batch: set('B-1') } })

      assert.deepInclude(after.stock.defaults, { batch: set('B-1') })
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
        after.context.map((found) => found.value),
        [context],
      )
      assert.deepInclude(after.stock.lots[0], { lot_id: FIRST, batch: set('B-2') })
    })

    test('with a price need a currency, from the lot or the defaults', async () => {
      const { edit, service } = capture()
      const priced: Extract<Change, { kind: 'lot' }> = {
        kind: 'lot',
        id: FIRST,
        stock: { price, base: { price: { mode: 'inherit' } } },
      }
      assert.strictEqual(await capture().refusal(priced), 'price_currency_required')

      const own = { mode: 'set' as const, value: { amount: '1.5', currency: 'USD' } }
      const paid = await capture().edit({ ...priced, stock: { ...priced.stock!, price: own } })
      assert.deepEqual(paid.stock.lots.at(-1)!.price, own)

      const read = (await service.read(BATCH)) as CaptureSnapshotDto
      await edit(settingsSave(read, { stock: { currency: set('AUD') } }))

      const after = await edit(priced)
      assert.deepEqual(after.stock.lots.at(-1)!.price, price)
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
