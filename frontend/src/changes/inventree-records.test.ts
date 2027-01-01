import { describe, expect, it } from 'vitest'
import { inventreePage, recordName } from './inventree-records'

describe('a record in InvenTree', () => {
  it('has a name for a sentence, and its page in the web app', () => {
    const named = (['part', 'stockitem', 'manufacturerpart', 'purchaseorder'] as const).map(
      (model) => [recordName({ model, pk: '7' }), inventreePage({ model, pk: '7' })],
    )
    expect(named).toEqual([
      ['Part #7', 'web/part/7/'],
      ['stock item #7', 'web/stock/item/7/'],
      ['manufacturer part #7', 'web/purchasing/manufacturer-part/7/'],
      ['purchase order #7', 'web/purchasing/purchase-order/7/'],
    ])
  })
})
