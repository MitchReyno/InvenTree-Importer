import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { newRecordsRun } from '#test/support/effects-run.ts'
import { onCreate, written } from '#test/support/fake-inventory.ts'
import { found, lostRun, notMade } from '#test/support/lost-run.ts'
import type { NewRecords } from '#test/support/new-records-plan.ts'

const NOTES = 'Quantity is approximate.\n\nLeads < 5 mm & bent'
const NOTED: NewRecords = {
  version: 5,
  makes: 'stock',
  stockTags: ['NOS'],
  details: { batch: '9402', notes: NOTES },
}

/** A run whose first note got no answer. */
const lostNote = (t: Parameters<typeof lostRun>[0]) =>
  lostRun(t, { records: NOTED, kind: 'stock_note' })

describe('effects-apply.service notes', () => {
  describe('a run that is answered', () => {
    useSystemClock()

    test('each line’s notes are one note on its own item, sent after its tags', async () => {
      const { apply, inventory, keys, state } = await newRecordsRun(NOTED)

      assert.strictEqual((await apply()).state, 'settled_complete')

      assert.deepEqual(inventory.writes().map(written), [
        'create_stock',
        'sendStockLink',
        'sendStockTags',
        'stock_note',
        'sendStockAttachment',
        'create_stock',
        'sendStockLink',
        'sendStockTags',
        'stock_note',
      ])
      const sent = inventory.calls
        .filter(([method, kind]) => method === 'sendSupported' && kind === 'stock_note')
        .map(([, , bytes]) => JSON.parse(String(bytes)) as unknown)
      const content = '<p>Quantity is approximate.</p><p>Leads &lt; 5 mm &amp; bent</p>'
      const note = { model_type: 'stockitem', title: 'Import notes', content }
      assert.deepEqual(sent, [
        { ...note, model_id: 7101 },
        { ...note, model_id: 7102 },
      ])
      assert.notProperty(inventory.records.get('create_stock:7101'), 'notes')
      assert.deepInclude(await state(keys.newNote), {
        certainty: 'confirmed',
        remotePks: ['13501'],
      })
    })

    test('a line without notes sends none', async () => {
      const { apply, inventory } = await newRecordsRun({ version: 5, makes: 'stock' })
      await apply()
      assert.notInclude(inventory.writes().map(written), 'stock_note')
    })

    test('a refused note settles, and the rest of the run goes on', async () => {
      const refusal = { status: 400, body: { content: ['Null characters are not allowed.'] } }
      const { apply, inventory, keys, state } = await newRecordsRun(
        NOTED,
        onCreate('stock_note', refusal),
      )

      await apply()

      assert.deepInclude(await state(keys.newNote), { certainty: 'none', rejected: true })
      assert.deepInclude(await state(keys.photo), { certainty: 'confirmed' })
      assert.deepInclude(await state(keys.note), { certainty: 'confirmed' })
      assert.lengthOf(
        inventory.writes().filter((call) => written(call) === 'stock_note'),
        2,
      )
    })

    test('a reply for other text or another item confirms nothing', async () => {
      const reply = {
        pk: 5,
        model_type: 'stock.stockitem',
        model_id: 7101,
        title: 'Import notes',
        content: '<p>Quantity is approximate.</p><p>Leads &lt; 5 mm &amp; bent</p>',
      }
      for (const change of [{ content: '<p>other</p>' }, { model_id: 7102 }, { title: 'x' }]) {
        const { apply, keys, state } = await newRecordsRun(
          NOTED,
          onCreate('stock_note', { status: 201, body: { ...reply, ...change } }),
        )
        assert.strictEqual((await apply()).state, 'recovery_required')
        assert.deepInclude(await state(keys.newNote), { certainty: 'unknown', remotePks: ['5'] })
      }
    })

    test('an inspected note that was deleted since stays confirmed, and is not sent again', async () => {
      const { apply, inventory, keys, recover, state } = await newRecordsRun(NOTED)
      await apply()
      inventory.records.delete('stock_note:13501')
      const sent = inventory.writes().length

      await apply([await recover(keys.newNote, 'verify_effect')])

      assert.deepInclude(await state(keys.newNote), {
        certainty: 'confirmed',
        verification: 'missing_or_changed',
      })
      assert.lengthOf(inventory.writes(), sent)
    })
  })

  describe('a note that got no answer', () => {
    test('stops the run, and is never sent again', async (t) => {
      const run = await lostNote(t)
      assert.strictEqual(run.key, run.keys.newNote)
      assert.notInclude(run.inventory.writes().map(written), 'sendStockAttachment')
      await expect(run.recover(run.key, 'resume_effect')).rejects.toThrow(
        'effect_create_not_recoverable',
      )
    })

    test('is settled by the note the operator found, once that note equals what was sent', async (t) => {
      const run = await lostNote(t)
      const note = run.inventory.records.get('stock_note:13501')!
      run.inventory.records.set('stock_note:13601', { ...note, pk: '13601', content: '<p>x</p>' })
      run.inventory.records.set('stock_note:13602', { ...note, pk: '13602', model_id: 29 })
      for (const [pk, seen] of [
        ['13601', { found: 'differs', fields: ['content'] }],
        ['13602', { found: 'elsewhere', fields: ['model_id'] }],
        ['13999', { found: 'missing', fields: [] }],
      ] as const) {
        await run.answer(found(pk))
        assert.deepInclude((await run.own()).answerFacts!.check, { found: seen.found })
        assert.deepEqual((await run.own()).answerFacts!.check!.fields, [...seen.fields])
      }

      await run.answer(found('13501'))

      assert.deepInclude(await run.own(), { certainty: 'confirmed', remotePks: ['13501'] })
      await run.apply([await run.recover(run.keys.photo, 'resume_effect')])
      assert.deepInclude(await run.state(run.keys.photo), { certainty: 'confirmed' })
    })

    test('is settled as never made on the operator’s word, with nothing read', async (t) => {
      const run = await lostNote(t)
      run.time.advance(6 * 60_000)
      const before = run.inventory.calls.length

      await run.answer(notMade())

      assert.lengthOf(run.inventory.calls, before)
      assert.deepInclude(await run.own(), { certainty: 'none', conflict: 'create_not_made' })
      assert.isNull((await run.state(run.keys.photo)).ruledOutBy, 'the photo still has its item')
    })
  })
})
