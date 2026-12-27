import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { partWithNone, startDatasheets } from '#test/support/datasheet-run.ts'
import { PAGES } from '#test/support/manufacturer-datasheets.ts'

useSystemClock()

describe('manufacturer-datasheet-apply.service', () => {
  test('cut pages and then their book go on the manufacturer part, each proven by download', async () => {
    for (const on of ['new', 'added', 'held'] as const) {
      const run = await startDatasheets(on, PAGES)
      run.answer(partWithNone)
      assert.strictEqual((await run.apply()).state, 'settled_complete', on)
      assert.deepEqual(
        run.files().map(({ comment }) => comment),
        ['Datasheet', 'Datasheet (full document)'],
      )
      for (const state of [await run.datasheet(), await run.book()]) {
        assert.deepInclude(state, { certainty: 'confirmed', verification: 'matches' })
      }
      const onPart = [...run.inventory.records.values()].filter((row) => row.model_type === 'part')
      assert.deepEqual(
        onPart.map(({ comment }) => comment),
        on === 'new' ? ['Datasheet', 'Datasheet (full document)'] : [],
        'a new Part gets the same files',
      )
    }
  })
})
