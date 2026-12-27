import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { partWithNone, startDatasheets } from '#test/support/datasheet-run.ts'
import { HELD_MAKER_PART, PAGES } from '#test/support/manufacturer-datasheets.ts'

useSystemClock()

describe('manufacturer-datasheet-apply.service, when what a file needs is lost or deleted', () => {
  test('a book whose pages someone deleted is never sent', async () => {
    const run = await startDatasheets('held', PAGES)
    run.answer(([method]) => (method === 'readPartAttachmentFile' ? 'drop' : undefined))
    await run.apply()
    run.answer(() => undefined)
    run.inventory.records.delete('attachment:13001')
    await run.look()

    assert.strictEqual((await run.datasheet()).conflict, 'own_record_missing')
    assert.deepInclude(await run.book(), { targetDeleted: true, dependencyUnconfirmed: false })
    assert.lengthOf(run.uploads(), 1)
  })

  test('a lost manufacturer part gets its files once named, and never if it wasn’t made', async () => {
    for (const named of [true, false]) {
      const run = await startDatasheets('added', PAGES)
      run.answer((call) =>
        call[0] === 'sendSupported' && call[1] === 'add_manufacturer_part'
          ? 'drop'
          : partWithNone(call),
      )
      await run.apply()
      const part = (await run.states()).find((state) => state.certainty === 'unknown')!
      const name = [...run.inventory.records].find(
        ([, row]) => row.MPN && row.part === '144' && row.pk !== HELD_MAKER_PART,
      )![0]
      const pk = name.split(':')[1]!
      await run.say(
        named ? { kind: 'name_record', remotePk: pk } : { kind: 'settle_not_made', shownPks: [] },
        part.operationKey,
      )

      if (named) {
        await run.apply([await run.recover((await run.datasheet()).operationKey, 'resume_effect')])
        await run.resume()
        assert.deepEqual(
          run.files().map((row) => row.model_id),
          [pk, pk],
        )
      } else {
        const states = [await run.datasheet(), await run.book()]
        assert.deepEqual(
          states.map((state) => state.ruledOutBy),
          ['not_made', 'not_made'],
        )
        assert.isEmpty(run.uploads())
      }
    }
  })
})
