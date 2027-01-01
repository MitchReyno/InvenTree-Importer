import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, expect, test, type TestContext } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { DRAFTS, SMALL, type CatalogueRecords } from '#test/support/catalogue-plan.ts'
import { catalogueRunFixture, CREATE_FAULTS, draftedRun } from '#test/support/catalogue-run.ts'
import { assertModelled } from '#test/support/part-effects.ts'

useSystemClock()

/** The smallest plan holding each kind of create. */
const CREATES = [
  ['memory', SMALL.memory],
  ['resistance', SMALL.resistance],
  ['resistanceLink', SMALL.resistance],
  ['acme', SMALL.acme],
] as const

describe('apply.service', () => {
  describe('a batch’s catalogue drafts', () => {
    async function catalogueRun(t: TestContext, records: CatalogueRecords) {
      const f = await catalogueRunFixture()
      testCleanup(t).after(() => f.dispose())
      const { fields, keys } = await draftedRun(f, records)
      const { runId } = await f.reserve(fields)
      const state = async (key: string) =>
        (await f.states(runId)).find((item) => item.operationKey === key)!
      return { f, runId, keys, state }
    }

    test('are created in InvenTree, then the Part on the records it made', async (t) => {
      const { f, runId, keys, state } = await catalogueRun(t, {})

      const result = await f.apply(runId)

      await assertModelled(f, runId)
      assert.strictEqual(result.state, 'settled_complete', JSON.stringify(result))
      const pk = async (key: string) => (await state(key)).remotePks[0]
      const body = async (path: string) =>
        (await f.requests('POST', path)).map((sent) => JSON.parse(sent.body.toString('utf8')))
      const category = await pk(keys.eprom)
      assert.deepEqual(await body('/api/part/category/'), [
        { name: 'Memory', parent: '81' },
        { name: 'EPROM', parent: await pk(keys.memory) },
      ])
      assert.deepEqual(await body('/api/parameter/template/'), [
        { name: 'Pull-up', units: 'ohm' },
        { name: 'Grade', choices: 'Commercial,Military' },
      ])
      assert.sameDeepMembers(await body('/api/part/category/parameters/'), [
        { category, template: await pk(keys.resistance) },
        { category, template: await pk(keys.grade) },
        { category, template: '11' },
      ])
      const [part] = await body('/api/part/?tags=true')
      assert.deepInclude(part, { category, copy_category_parameters: false })
      const [maker] = await body('/api/company/part/manufacturer/')
      assert.strictEqual(maker.manufacturer, await pk(keys.acme))
    })

    test('a lost reply holds the run, and neither it nor what needs it is sent again', async (t) => {
      for (const [name, records] of CREATES) {
        const { lost, path } = CREATE_FAULTS[name]
        const { f, runId, keys, state } = await catalogueRun(t, records)
        await f.fixture.fake.fault(lost)

        assert.strictEqual((await f.apply(runId)).state, 'recovery_required', name)
        assert.deepInclude(await state(keys[name]), { certainty: 'unknown', remotePks: [] })
        await f.fixture.fake.fault('')
        await f.apply(runId)

        assert.lengthOf(await f.requests('POST', path), 1, name)
        assert.isEmpty(await f.requests('POST', '/api/stock/'), name)
      }
    })

    test('a reply that says too little is settled by reading the record, or its deletion', async (t) => {
      for (const [name, records] of CREATES) {
        const { misread, model } = CREATE_FAULTS[name]
        for (const deleted of [false, true]) {
          const { f, runId, keys, state } = await catalogueRun(t, records)
          await f.fixture.fake.fault(misread)
          assert.strictEqual((await f.apply(runId)).state, 'recovery_required', name)
          const { remotePks } = await state(keys[name])
          assert.lengthOf(remotePks, 1, name)
          await f.fixture.fake.fault('')
          if (deleted) {
            await f.fixture.fake.deleteCatalogue(model, remotePks[0]!)
          }

          const check = await f.recover(runId, keys[name], 'verify_effect')
          await f.apply(runId, { recoveryIds: [check] })

          await assertModelled(f, runId)
          assert.deepInclude(
            await state(keys[name]),
            deleted
              ? { certainty: 'none', conflict: 'own_record_missing' }
              : { certainty: 'confirmed', conflict: null },
            name,
          )
          assert.strictEqual((await state(keys.stock)).targetDeleted, deleted, name)
        }
      }
    })

    test('a refusal names its fields, and what needed it is never sent', async (t) => {
      const { f, runId, keys, state } = await catalogueRun(t, {
        ...SMALL.resistance,
        drafts: {
          ...SMALL.resistance.drafts,
          resistance: {
            ...DRAFTS.resistance,
            spec: { ...DRAFTS.resistance.spec, units: 'bogons' },
          },
        },
      })

      assert.strictEqual((await f.apply(runId)).state, 'settled_incomplete')

      assert.deepInclude(await state(keys.resistance), {
        certainty: 'none',
        rejected: true,
        refusedFields: ['units'],
      })
      assert.strictEqual((await state(keys.stock)).ruledOutBy, 'not_made')
      assert.isEmpty(await f.requests('POST', '/api/part/?tags=true'))
    })

    test('a later round uses the records an earlier one made, and may not make them again', async (t) => {
      const { f, runId, keys, state } = await catalogueRun(t, SMALL.memory)
      // Both rounds were prepared before either was applied.
      const again = await draftedRun(f, SMALL.memory, 'b')
      await expect(f.reserve(again.fields)).rejects.toThrow('source_reserved')
      assert.strictEqual((await f.apply(runId)).state, 'settled_complete')
      await expect(f.reserve(again.fields)).rejects.toThrow()

      const made = async (key: string) => {
        const { remotePks, createIntentId } = await state(key)
        return { runId, intentId: createIntentId!, pk: remotePks[0]! }
      }
      const other = {
        subjectId: f.capture.partId,
        spec: { ...SMALL.memory.spec, name: 'Another Part' },
        priors: { memory: await made(keys.memory) },
      }
      const next = await f.reserve((await draftedRun(f, other, 'b')).fields)
      assert.strictEqual((await f.apply(next.runId)).state, 'settled_complete')

      assert.lengthOf(await f.requests('POST', '/api/part/category/'), 1)
      const { remotePks } = await state(keys.memory)
      const [, sent] = await f.requests('POST', '/api/part/?tags=true')
      assert.deepInclude(JSON.parse(sent!.body.toString('utf8')), { category: remotePks[0] })
    })
  })
})
