import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { LATER_RUN } from '#test/support/effects-run.ts'
import { journalRead } from '#test/support/fake-executor.ts'
import { deletedReply } from '#test/support/fake-inventory.ts'
import { newRecordsBatch } from '#test/support/made-records.ts'

useSystemClock()

async function applyAll() {
  const run = await newRecordsBatch({ makes: 'records', photographed: false })
  await run.apply()
  return run
}

describe('made-records.service', () => {
  test('what a round made goes once a later round finds it deleted, and is back if it is found again', async () => {
    const run = await applyAll()
    const { keys, read, states, tables } = run
    const made = await states()
    const pkOf = (key: string) => made.find((state) => state.operationKey === key)!.remotePks[0]!
    const ask = (kind: string, pk: string) => ({ kind, pk })
    const part = ask('get_tagged_part', pkOf(keys.createPart))
    const shelf = ask('get_location', pkOf(keys.createLocation))
    const outcomes = async () =>
      Object.fromEntries((await read()).map(({ kind, round }) => [kind, round.outcome]))
    const all = (outcome: 'made' | 'gone') => ({
      part: outcome,
      manufacturer_part: outcome,
      supplier_part: outcome,
      parameter: outcome,
    })
    assert.deepEqual(await outcomes(), { ...all('made'), draft: 'made' })

    // InvenTree deletes what a Part has with it, and says so only of the Part.
    journalRead(tables, LATER_RUN.runId, part, deletedReply('create_part'))
    assert.deepEqual(await outcomes(), { ...all('gone'), draft: 'made' })
    journalRead(tables, LATER_RUN.runId, shelf, deletedReply('create_location'))
    assert.deepEqual(await outcomes(), { ...all('gone'), draft: 'gone' })

    // As when a backup is restored. Another record's answer says nothing of this one.
    journalRead(tables, LATER_RUN.runId, part, { status: 200, body: { pk: 1 } })
    assert.deepEqual(await outcomes(), { ...all('gone'), draft: 'gone' })
    journalRead(tables, LATER_RUN.runId, part, { status: 200, body: { pk: Number(part.pk) } })
    assert.deepEqual(await outcomes(), { ...all('made'), draft: 'gone' })
    journalRead(tables, LATER_RUN.runId, part, deletedReply('create_part'))
    assert.deepEqual(await outcomes(), { ...all('gone'), draft: 'gone' })
  })

  test('a supplier part or a value deleted alone goes once it is checked, and its Part stays', async () => {
    const { apply, inventory, keys, read, recover, state } = await applyAll()
    const { records } = inventory
    const checked = [keys.supplier, keys.parameter]
    const outcomes = async (): Promise<Record<string, string>> =>
      Object.fromEntries((await read()).map(({ kind, round }) => [kind, round.outcome]))
    const both = (outcome: 'made' | 'gone'): Record<string, string> => ({
      supplier_part: outcome,
      parameter: outcome,
      part: 'made',
    })
    const check = async () =>
      apply(await Promise.all(checked.map((key) => recover(key, 'verify_effect'))))
    const pks = await Promise.all(checked.map(async (key) => (await state(key)).remotePks[0]!))
    const rows = [...records].filter(([name]) => pks.some((pk) => name.endsWith(`:${pk}`)))
    assert.lengthOf(rows, checked.length)

    rows.forEach(([name]) => records.delete(name))
    assert.deepInclude(await outcomes(), both('made'), 'nothing has looked yet')
    await check()
    assert.deepInclude(await outcomes(), both('gone'))
    rows.forEach(([name, row]) => records.set(name, row))
    await check()
    assert.deepInclude(await outcomes(), both('made'))
  })
})
