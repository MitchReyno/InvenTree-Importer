import { canonical } from '@invimport/contracts/json'
import { assert, describe, expect, test } from 'vitest'
import { stockBytes } from '#/execution/plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { fakeExecutor, RUN, STOCK_PLAN, stockLine } from '#test/support/fake-executor.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { resolvedStockOperation, stockIndexBytes } from './effects-output.service.ts'

useSystemClock()

/** A settled run and its stock lines: one on its new Part and location, one on existing records. */
async function settled(missing: string | null = null) {
  const { plan, keys } = newRecordsPlan()
  const run = await effectsRun(plan, ([method, kind]) =>
    method === 'readSupported' && kind === missing ? { status: 404, body: {} } : undefined,
  )
  const [onNew, onExisting] = plan.operations
  const resolve = (operation = onNew!) =>
    resolvedStockOperation(run.client, RUN.runId, plan, operation)
  return { ...run, keys, onNew: onNew!, onExisting: onExisting!, resolve }
}

describe('effects-output.service', () => {
  test('a line on new records gets the ones its run made', async () => {
    const { apply, onExisting, onNew, resolve } = await settled()
    await expect(resolve()).rejects.toThrow('part_output_unavailable')

    await apply()

    const { locationOperationKey: _key, ...fields } = onNew
    assert.deepEqual<unknown>(await resolve(), { ...fields, part: '8101', location: '12001' })
    const existing = await resolve(onExisting)
    assert.deepEqual([existing.part, existing.location], [onExisting.part, onExisting.location])
  })

  test('a new location found missing is no longer given out, though a Part still is', async () => {
    const place = await settled('create_location')
    await place.apply()
    await place.apply([await place.recover(place.keys.createLocation, 'verify_effect')])
    await expect(place.resolve()).rejects.toThrow('location_output_unavailable')

    // Stock already on the Part still names it (`resolvedStockOperation`).
    const part = await settled('create_part')
    await part.apply()
    await part.apply([await part.recover(part.keys.createPart, 'verify_effect')])
    assert.strictEqual((await part.resolve()).part, '8101')
  })

  test('a plan that makes no Part resolves only lines naming one', async () => {
    const { client } = fakeExecutor()
    const line = stockLine(1)

    assert.deepEqual(await resolvedStockOperation(client, RUN.runId, STOCK_PLAN, line), line)
    await expect(
      resolvedStockOperation(client, RUN.runId, STOCK_PLAN, {
        ...line,
        part: null,
        partOperationKey: line.operationKey,
      }),
    ).rejects.toThrow('part_output_unavailable')
  })

  test('an effects line is indexed whole, an earlier line as its request', async () => {
    const { onNew } = await settled()
    const line = stockLine(1)

    assert.strictEqual(String(stockIndexBytes(onNew, stockBytes, canonical)), canonical(onNew))
    assert.isTrue(stockIndexBytes(line, stockBytes, canonical).equals(stockBytes(line)))
  })
})
