import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { kinds, newRecordsBatch } from '#test/support/made-records.ts'

useSystemClock()

describe('made-records.service', () => {
  test('what InvenTree refused is left out, though its Part was made', async () => {
    const { apply, read } = await newRecordsBatch({ makes: 'each' }, ([method, kind]) =>
      method === 'sendSupported' && kind === 'supplier'
        ? { status: 400, body: { SKU: ['Not allowed'] } }
        : undefined,
    )
    await apply()
    const made = kinds(await read())
    assert.includeMembers(made, ['part', 'manufacturer_part'])
    assert.notInclude(made, 'supplier_part')
  })
})
