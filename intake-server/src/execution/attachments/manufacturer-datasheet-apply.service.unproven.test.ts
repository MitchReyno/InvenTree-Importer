import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { startDatasheets } from '#test/support/datasheet-run.ts'
import { HELD_MAKER_PART } from '#test/support/manufacturer-datasheets.ts'

useSystemClock()

const UNAVAILABLE = { status: 503, body: {} }

describe('manufacturer-datasheet-apply.service, for an upload not proven to be there', () => {
  test('a lost upload stops the run and is never sent again', async () => {
    const run = await startDatasheets()
    run.answer(([method]) => (method === 'sendManufacturerDatasheet' ? 'drop' : undefined))
    await run.apply()
    await run.apply()

    assert.deepInclude(await run.datasheet(), { certainty: 'unknown', remotePks: [] })
    assert.lengthOf(run.uploads(), 1)
    await expect(run.look()).rejects.toThrow('unattributed_effect_not_verifiable')
  })

  test('a file not proven by its download is looked for, never sent again', async () => {
    const run = await startDatasheets()
    run.answer(([method]) => (method === 'readPartAttachmentFile' ? UNAVAILABLE : undefined))
    await run.apply()
    assert.deepInclude(await run.datasheet(), { certainty: 'unknown', verification: 'unavailable' })
    run.answer(() => undefined)
    await run.look()

    assert.strictEqual((await run.datasheet()).certainty, 'confirmed')
    assert.lengthOf(run.uploads(), 1)
  })

  test('a file deleted along with its manufacturer part is settled', async () => {
    const run = await startDatasheets()
    run.answer(([method]) => (method === 'readPartAttachmentFile' ? UNAVAILABLE : undefined))
    await run.apply()
    run.answer(() => undefined)
    run.inventory.records.delete('attachment:13001')
    run.inventory.records.delete(`other:${HELD_MAKER_PART}`)
    await run.look()

    assert.deepInclude(await run.datasheet(), {
      certainty: 'none',
      conflict: 'attachment_parent_missing',
    })
  })
})
