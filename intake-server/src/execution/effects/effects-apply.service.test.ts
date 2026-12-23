import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { cancelRun } from '#/execution/authority.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { EMPTY_PARAMETER, EXISTING_PART, existingPartPlan } from '#test/support/effects-run-plan.ts'
import { effectsRun, newRecordsRun } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { written } from '#test/support/fake-inventory.ts'

useSystemClock()

describe('effects-apply.service', () => {
  test('a run makes its records, then the stock that needs them', async () => {
    const { apply, inventory, keys, state } = await newRecordsRun()

    const settled = await apply()

    assert.strictEqual(settled.state, 'settled_complete')
    assert.deepEqual(inventory.writes().map(written), [
      'create_location',
      'create_company',
      'create_part',
      'parameter',
      'manufacturer',
      'supplier',
      'sendPartAttachment',
      'create_stock',
      'create_stock',
    ])
    // The first line goes on the new Part, in the new location, under its own key.
    const [part] = (await state(keys.createPart)).remotePks
    const [location] = (await state(keys.createLocation)).remotePks
    assert.deepInclude(inventory.records.get('create_stock:7101'), { part, location })
    assert.deepInclude(inventory.records.get('create_stock:7102'), { part: EXISTING_PART })
  })

  test('a `/4` run links and photographs each line before it starts the next', async () => {
    const { apply, inventory } = await newRecordsRun({ version: 4 })

    assert.strictEqual((await apply()).state, 'settled_complete')
    assert.deepEqual(inventory.writes().map(written).slice(-5), [
      'create_stock',
      'sendStockLink',
      'sendStockAttachment',
      'create_stock',
      'sendStockLink',
    ])
  })

  test('every write is witnessed first, and a settled run gives up its source', async () => {
    const { apply, inventory, tables, witnessed } = await newRecordsRun({ makes: 'part' })

    await apply()

    const creates = tables.executor_supported_intent!.filter((row) => row.kind === 'create')
    assert.deepEqual(
      witnessed,
      creates.map((row, index) => ({ intentId: row.id, sent: index })),
    )
    assert.lengthOf(inventory.writes(), creates.length)
    assert.isNull(tables.executor_guard![0]!.active_run)
  })

  test('a new company with a logo is sent with it, in one request', async () => {
    const { apply, inventory, keys, state } = await newRecordsRun({ logo: true })

    await apply()

    assert.strictEqual((await state(keys.createCompany)).certainty, 'confirmed')
    assert.include(inventory.writes().map(written), 'sendCompanyWithImage')
    const [, body] = inventory.calls.find(([method]) => method === 'sendCompanyWithImage')!
    assert.include(String(body), 'evidence file 501')

    const { apply: withoutStore, inventory: untouched } = await newRecordsRun({ logo: true })
    await expect(withoutStore([], { mediaStore: undefined })).rejects.toThrow(
      'media_storage_unavailable',
    )
    assert.notInclude(untouched.writes().map(written), 'sendCompanyWithImage')
  })

  describe('a run that fills gaps on an existing Part', () => {
    const { plan, fills } = existingPartPlan()
    const page = (results: object[]) => ({
      status: 200,
      body: { count: results.length, next: null, previous: null, results },
    })
    const row = { model_type: 'part.part', model_id: Number(EXISTING_PART), data: '1' }

    test('leaves fields someone else has filled, and still makes its stock', async () => {
      const { apply, inventory, states } = await effectsRun(plan, ([method, asked]) => {
        if (method !== 'matchList') {
          return undefined
        }
        if ((asked as { kind: string }).kind === 'list_part_attachments') {
          const file = { filename: 'other.pdf', attachment: '/media/other.pdf', link: null }
          return page([{ ...row, ...file, pk: 1, model_type: 'part', comment: 'Datasheet' }])
        }
        return page([
          { ...row, pk: 2, template: Number(fills.newParameter.template) },
          { ...row, pk: Number(EMPTY_PARAMETER), template: Number(fills.emptyParameter.template) },
        ])
      })

      await apply()

      assert.deepEqual(inventory.writes().map(written), ['create_stock'])
      assert.sameMembers(
        (await states()).map((state) => state.conflict),
        ['datasheet_present', 'parameter_present', 'parameter_filled', null],
      )
    })

    test('stops when it cannot tell whether a field is empty', async () => {
      const { apply, inventory } = await effectsRun(plan)

      await apply()

      assert.lengthOf(inventory.writes(), 0)
      assert.lengthOf(
        inventory.calls.filter(([method]) => method === 'matchList'),
        1,
      )
    })
  })

  test('a cancelled run writes nothing', async () => {
    const { apply, client, inventory } = await newRecordsRun({ makes: 'stock' })
    await cancelRun(client, RUN.runId, RUN.actorId)

    assert.strictEqual((await apply()).state, 'settled_incomplete')
    assert.lengthOf(inventory.calls, 0)
  })

  test('only this run’s recoveries, under its own capability', async () => {
    const { apply, deps, inventory } = await newRecordsRun({ makes: 'stock' })
    const profile = { ...deps.profile, effectsCapability: 'owned-fake-effects/1' as const }

    await expect(apply([testId('8', 9)])).rejects.toThrow('recovery_scope_mismatch')
    await expect(apply([], { profile })).rejects.toThrow('effects_apply_capability_unavailable')
    assert.lengthOf(inventory.calls, 0)
  })
})
