import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { newRecordsRun } from '#test/support/effects-run.ts'
import { fakeExecutor, journalCreate, RUN, STOCK_PLAN } from '#test/support/fake-executor.ts'
import { FIRST } from '#test/support/fake-inventory.ts'
import { approvedStock, journalledStock } from './stock-outcome.service.ts'

useSystemClock()

const KEY = STOCK_PLAN.operations[0]!.operationKey

describe('stock-outcome.service', () => {
  test('a stock-only run’s lines are read from its own journal', async () => {
    const { client, tables } = fakeExecutor()
    const line = async () => (await journalledStock(client, RUN.runId, STOCK_PLAN))[0]
    assert.deepEqual(await line(), { operationKey: KEY, certainty: 'none', remotePk: null })

    journalCreate(tables, KEY, { id: testId('f', 1), certainty: 'unknown' })
    assert.deepInclude(await line(), { certainty: 'unknown', remotePk: null })
  })

  test('its made line names the item', async () => {
    const { client, tables } = fakeExecutor()
    journalCreate(tables, KEY, { id: testId('f', 1) })

    const [line] = await approvedStock(client, RUN.runId)

    assert.deepInclude(line, { certainty: 'confirmed', remotePk: '7101' })
  })

  test('an effects run’s lines are its stock steps, and no other', async () => {
    const run = await newRecordsRun({ version: 5, makes: 'stock' })
    await run.apply()

    const lines = await approvedStock(run.client, RUN.runId)

    assert.deepEqual(
      lines.map(({ certainty, remotePk }) => [certainty, remotePk]),
      [
        ['confirmed', String(FIRST.create_stock)],
        ['confirmed', String(FIRST.create_stock + 1)],
      ],
    )
  })

  test('a run that isn’t there is refused, not read as having made nothing', async () => {
    const { client } = fakeExecutor()
    await expect(approvedStock(client, testId('f', 9))).rejects.toThrow('run_authority_missing')
  })
})
