import { assert, describe, test } from 'vitest'
import type { GivenAnswer } from '#/execution/effects/create-answers.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { otherFile, partWithNone, startDatasheets } from '#test/support/datasheet-run.ts'
import type { Instead } from '#test/support/fake-inventory.ts'
import { HELD_MAKER_PART, PAGES } from '#test/support/manufacturer-datasheets.ts'

useSystemClock()

const NOT_MADE: GivenAnswer = { kind: 'settle_not_made', shownPks: [] }

describe('manufacturer-datasheet-apply.service, once an upload or its manufacturer part is lost', () => {
  describe('an upload InvenTree kept without saying which', () => {
    const REFUSED = { status: 400, body: { attachment: ['Not allowed'] } }

    /** The first upload is stored, and then gets `reply`. */
    async function lost(reply: ReturnType<Instead> = 'drop') {
      const run = await startDatasheets('held', PAGES)
      run.answer(([method]) =>
        method === 'sendManufacturerDatasheet' && run.uploads().length === 1 ? reply : undefined,
      )
      await run.apply()
      assert.deepInclude(await run.datasheet(), {
        certainty: 'unknown',
        remotePks: [],
        rejected: false,
      })
      return run
    }

    test('is confirmed by its ID, refused or lost, and its book goes on', async () => {
      for (const reply of [REFUSED, 'drop'] as const) {
        const run = await lost(reply)
        await run.say({ kind: 'name_record', remotePk: '13001' })
        assert.deepInclude(await run.datasheet(), {
          certainty: 'confirmed',
          remotePks: ['13001'],
        })
        await run.resume()
        assert.strictEqual((await run.book()).certainty, 'confirmed')
        assert.lengthOf(run.uploads(), 2, 'neither is sent twice')
      }
    })

    test('is never made, and then nor is its book', async () => {
      const run = await lost(REFUSED)
      run.inventory.records.delete('attachment:13001')
      await run.say(NOT_MADE)
      assert.deepInclude(await run.datasheet(), { certainty: 'none', conflict: 'create_not_made' })
      assert.strictEqual((await run.book()).ruledOutBy, 'not_made')
    })

    test('is kept as it is once it differs, which rules its book out', async () => {
      const run = await lost()
      const row = run.inventory.records.get('attachment:13001')!
      run.inventory.records.set('attachment:13001', { ...row, comment: 'edited' })
      await run.say({ kind: 'name_record', remotePk: '13001' })
      assert.deepInclude((await run.datasheet()).answerFacts!.check, {
        found: 'differs',
        fields: ['comment'],
      })
      await run.say({ kind: 'keep_as_found', remotePk: '13001' })
      assert.strictEqual((await run.book()).ruledOutBy, 'kept_as_found')
    })

    test('isn’t one on another record, nor settled by the 404 of an ID', async () => {
      const run = await lost()
      run.inventory.records.set('attachment:900', { ...otherFile('Datasheet'), model_id: '89' })
      for (const [remotePk, found] of [
        ['900', 'elsewhere'],
        ['999', 'missing'],
      ] as const) {
        await run.say({ kind: 'name_record', remotePk })
        const own = await run.datasheet()
        assert.deepInclude(own, { certainty: 'unknown', conflict: null, remotePks: [] })
        assert.deepInclude(own.answerFacts!.check, { remotePk, found })
      }
    })

    test('takes an answer after its manufacturer part is gone, whose files a cascade leaves', async () => {
      for (const kept of [true, false]) {
        const run = await lost()
        run.inventory.records.delete(`other:${HELD_MAKER_PART}`)
        if (kept) {
          await run.say({ kind: 'name_record', remotePk: '13001' })
        } else {
          run.inventory.records.delete('attachment:13001')
          await run.say(NOT_MADE)
        }
        assert.strictEqual((await run.datasheet()).certainty, kept ? 'confirmed' : 'none')
      }
    })
  })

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
      await run.say(named ? { kind: 'name_record', remotePk: pk } : NOT_MADE, part.operationKey)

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
